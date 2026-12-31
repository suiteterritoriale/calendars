<?php
/**
 * ResourceAutoSchedulePlugin - Resource principal management for CalDAV.
 *
 * Handles two aspects of resource principals (ROOM/RESOURCE):
 *
 * 1. **Auto-scheduling**: Intercepts iTIP messages and automatically accepts
 *    or declines based on:
 *    - The resource's auto-schedule mode (automatic, accept-always, decline-always, manual)
 *    - Calendar conflict detection (for 'automatic' mode)
 *    - Org scoping (rejects cross-org bookings)
 *
 * 2. **MKCALENDAR blocking**: Resources have exactly one calendar (created
 *    during provisioning). Additional calendar creation is rejected.
 *
 * Runs BEFORE Schedule\Plugin's scheduleLocalDelivery (default priority 100)
 * so that:
 *   - acceptInvitation's PARTSTAT mutation persists into the file that
 *     scheduleLocalDelivery writes (priority 90 < 100).
 *   - declineInvitation can return false to short-circuit event
 *     propagation, preventing scheduleLocalDelivery from delivering
 *     a declined message at all.
 *
 * SchedulePlugin calls writeAnswers after the delivery, to show the answer in
 * the event of the organizer.
 *
 * $message->scheduleStatus does not prevent an email. HttpCallbackIMipPlugin
 * finds the resource addresses itself, and sends nothing to them.
 */

namespace Calendars\SabreDav;

use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\ITip\Message;
use Sabre\VObject\Property;
use Sabre\VObject\Reader;
use Sabre\VObject\Recur\EventIterator;
use Sabre\VObject\Recur\NoInstancesException;
use Sabre\CalDAV\Backend\PDO as CalDAVBackend;

class ResourceAutoSchedulePlugin extends ServerPlugin
{
    /** @var Server */
    protected $server;

    /** @var \PDO */
    private $pdo;

    /** @var CalDAVBackend */
    private $caldavBackend;

    /**
     * PARTSTAT that each resource gave since the last writeAnswers, by address,
     * and if the change of the event was significant.
     *
     * @var array<string, array{string, bool}>
     */
    private array $answers = [];

    /** Custom namespace for resource properties */
    private const NS = 'urn:lasuite:calendars';

    public function __construct(\PDO $pdo, CalDAVBackend $caldavBackend)
    {
        $this->pdo = $pdo;
        $this->caldavBackend = $caldavBackend;
    }

    public function getPluginName()
    {
        return 'resource-auto-schedule';
    }

    public function initialize(Server $server)
    {
        $this->server = $server;
        // Priority 90: runs BEFORE Schedule\Plugin::scheduleLocalDelivery
        // (default priority 100). This is critical: the auto-accept path
        // mutates $message->message in place to set PARTSTAT=ACCEPTED on
        // the resource attendee, and that mutation must be visible when
        // scheduleLocalDelivery runs and writes the file. Running AFTER
        // (the previous priority 120) would lose the mutation entirely.
        // For decline, autoSchedule returns false to stop propagation
        // so scheduleLocalDelivery never runs at all.
        $server->on('schedule', [$this, 'autoSchedule'], 90);
        // Priority 110: runs between the local delivery and HttpCallbackIMipPlugin
        // (120), which can replace the status of the delivery.
        $server->on('schedule', [$this, 'checkDelivery'], 110);
        // Priority 200: runs BEFORE Schedule\Plugin's propFindEarly (150)
        // which hardcodes calendar-user-type to 'INDIVIDUAL'. By setting
        // the real value first, the Schedule\Plugin's handle() becomes a no-op.
        $server->on('propFind', [$this, 'propFindResourceType'], 200);
        // Block additional calendar creation on resource principals
        $server->on('beforeMethod:MKCALENDAR', [$this, 'blockMkCalendar'], 90);
        // Cross-org isolation for read access on resource calendars.
        // ResourceCalendar grants {DAV:}read to {DAV:}authenticated so
        // same-org users can see what is booked on a shared room; this
        // hook prevents that grant from leaking content cross-org.
        $server->on('beforeMethod:GET', [$this, 'restrictCrossOrgRead'], 99);
        $server->on('beforeMethod:PROPFIND', [$this, 'restrictCrossOrgRead'], 99);
        $server->on('beforeMethod:REPORT', [$this, 'restrictCrossOrgRead'], 99);
    }

    /**
     * Reject reads on resource calendars when the requester's org does
     * not match the resource principal's org.
     *
     * Looks up the resource principal directly via the URL's
     * ``calendars/resources/{id}`` segment so we never have to wait for
     * SabreDAV to instantiate the node and run the ACL plugin (the
     * grant in ``ResourceCalendar`` would already have admitted the
     * cross-org caller by the time the ACL check ran).
     *
     * @return bool|null
     */
    public function restrictCrossOrgRead($request)
    {
        $path = $request->getPath();
        if (!preg_match('#^calendars/resources/([^/]+)#', $path, $matches)) {
            return null;
        }
        $resourceId = urldecode($matches[1]);
        $principalUri = 'principals/resources/' . $resourceId;

        try {
            $stmt = $this->pdo->prepare(
                'SELECT org_id FROM principals WHERE uri = ? LIMIT 1'
            );
            $stmt->execute([$principalUri]);
            $resourceOrgId = $stmt->fetchColumn();
        } catch (\Exception $e) {
            error_log(
                "[ResourceAutoSchedulePlugin] DB error in restrictCrossOrgRead: "
                . $e->getMessage()
            );
            // Fail-closed: refuse rather than leak.
            throw new \Sabre\DAV\Exception\Forbidden(
                'Cannot verify organization for resource calendar'
            );
        }

        if ($resourceOrgId === false || $resourceOrgId === null || $resourceOrgId === '') {
            // Resource has no org_id at all — should never happen for
            // properly provisioned resources. Fail-closed.
            throw new \Sabre\DAV\Exception\Forbidden(
                'Resource has no organization'
            );
        }

        $requesterOrgId = $request->getHeader('X-LS-Org-Id');
        if (!$requesterOrgId || $requesterOrgId !== $resourceOrgId) {
            throw new \Sabre\DAV\Exception\Forbidden(
                'Cross-organization access to resource calendars is not allowed'
            );
        }

        return null;
    }

    /**
     * Block MKCALENDAR on resource principal calendar homes.
     * Resources have exactly one calendar created during provisioning.
     */
    public function blockMkCalendar($request, $response)
    {
        if (preg_match('#^calendars/resources/#', $request->getPath())) {
            throw new \Sabre\DAV\Exception\Forbidden(
                'Resource principals can only have one calendar. '
                . 'Additional calendar creation is not allowed.'
            );
        }
    }

    /**
     * Set the correct calendar-user-type for resource principals.
     *
     * Schedule\Plugin::propFindEarly (priority 150) hardcodes INDIVIDUAL via
     * handle(), which only fires when the property isn't already resolved.
     * By setting the real DB value here at priority 200 via set(), we pre-empt it.
     *
     * Identifies resource principals by URL prefix (``principals/resources/``)
     * — the node class returned by ``ResourcePrincipalCollection`` is just
     * ``SchedulablePrincipal`` (a thin ``CalDAV\Principal\User`` subclass)
     * which is also used for individual users, so an instanceof check on
     * any concrete class would either match users too or never match at
     * all (which is what the previous bogus ``ResourcePrincipal`` reference
     * did — that class doesn't exist).
     */
    public function propFindResourceType(\Sabre\DAV\PropFind $propFind, \Sabre\DAV\INode $node)
    {
        if (!($node instanceof \Sabre\DAVACL\IPrincipal)) {
            return;
        }
        $url = $node->getPrincipalUrl();
        if (strpos($url, 'principals/resources/') !== 0) {
            return;
        }

        $props = $node->getProperties(
            ['{urn:ietf:params:xml:ns:caldav}calendar-user-type']
        );
        $cutype = $props['{urn:ietf:params:xml:ns:caldav}calendar-user-type'] ?? null;
        if ($cutype) {
            $propFind->set('{urn:ietf:params:xml:ns:caldav}calendar-user-type', $cutype);
        }
    }

    /**
     * Handle scheduling messages to resource principals.
     *
     * Returning ``false`` from this listener stops event propagation,
     * which is how decline (and manual-pending) paths prevent
     * ``Schedule\Plugin::scheduleLocalDelivery`` from writing the
     * declined message to the resource calendar. Accept paths return
     * null so the chain continues to scheduleLocalDelivery, which then
     * writes the (already PARTSTAT-mutated) message.
     *
     * @param Message $message
     * @return bool|null false = stop propagation; null = continue
     */
    public function autoSchedule(Message $message)
    {
        // Only handle REQUEST method (new invitations and updates)
        if ($message->method !== 'REQUEST') {
            return null;
        }

        // Only handle messages to resource principals
        $recipientPrincipal = $this->resolveRecipientPrincipal($message->recipient);
        if (!$recipientPrincipal) {
            return null;
        }

        $cutype = $recipientPrincipal['calendar_user_type'] ?? 'INDIVIDUAL';
        if (!in_array($cutype, ['ROOM', 'RESOURCE'], true)) {
            return null;
        }

        // Enforce org scoping: reject cross-org bookings
        $requestOrgId = $this->server->httpRequest
            ? $this->server->httpRequest->getHeader('X-LS-Org-Id')
            : null;
        $resourceOrgId = $recipientPrincipal['org_id'] ?? null;

        if ($resourceOrgId) {
            if (!$requestOrgId || $requestOrgId !== $resourceOrgId) {
                $this->declineInvitation($message, 'Cross-organization booking not allowed');
                return false;
            }
        }

        // Read auto-schedule mode from propertystorage
        $mode = $this->getAutoScheduleMode($recipientPrincipal['uri']);

        switch ($mode) {
            case 'accept-always':
                $this->acceptInvitation($message);
                return null;

            case 'decline-always':
                $this->declineInvitation($message, 'Resource is offline');
                return false;

            case 'manual':
                // Leave as NEEDS-ACTION for manual approval
                // But still set scheduleStatus to prevent email delivery
                // and stop propagation so scheduleLocalDelivery does
                // not auto-deliver the pending request.
                $message->scheduleStatus = '1.0;Pending manual approval';
                $this->recordAnswer($message, 'NEEDS-ACTION');
                return false;

            case 'automatic':
            default:
                if ($this->hasConflict($recipientPrincipal, $message)) {
                    $this->declineInvitation($message, 'Resource is busy');
                    return false;
                }
                $this->acceptInvitation($message);
                return null;
        }
    }

    /**
     * Resolve the recipient email to a principal record.
     *
     * @param string $recipient mailto: URI
     * @return array|null Principal row or null
     */
    private function resolveRecipientPrincipal($recipient)
    {
        $email = $this->extractEmail($recipient);
        if (!$email) {
            return null;
        }

        try {
            $stmt = $this->pdo->prepare(
                'SELECT id, uri, email, calendar_user_type, org_id'
                . ' FROM principals WHERE email = ?'
            );
            $stmt->execute([strtolower($email)]);
            return $stmt->fetch(\PDO::FETCH_ASSOC) ?: null;
        } catch (\Exception $e) {
            error_log("[ResourceAutoSchedulePlugin] DB error: " . $e->getMessage());
            return null;
        }
    }

    /**
     * Extract email from a mailto: URI.
     *
     * @param string $uri
     * @return string|null
     */
    private function extractEmail($uri)
    {
        if (stripos($uri, 'mailto:') === 0) {
            return strtolower(substr($uri, 7));
        }
        return null;
    }

    /**
     * Get auto-schedule mode from propertystorage.
     *
     * @param string $principalUri
     * @return string
     */
    private function getAutoScheduleMode($principalUri)
    {
        try {
            $stmt = $this->pdo->prepare(
                "SELECT value FROM propertystorage"
                . " WHERE path = ? AND name = '{" . self::NS . "}auto-schedule-mode'"
            );
            $stmt->execute([$principalUri]);
            $result = $stmt->fetchColumn();
            return $result ?: 'automatic';
        } catch (\Exception $e) {
            error_log("[ResourceAutoSchedulePlugin] Failed to read auto-schedule mode: " . $e->getMessage());
            return 'automatic';
        }
    }

    /**
     * Check if the resource is busy on a date of the incoming event.
     *
     * One busy date is a conflict for the full series. The check ignores the
     * dates that ended. It covers at least one year from the first date that
     * needs the resource. When it fails, the resource counts as busy.
     *
     * @param array $principal
     * @param Message $message
     * @return bool
     */
    private function hasConflict($principal, Message $message)
    {
        if (!$message->message) {
            return false;
        }

        $calendarId = $this->getResourceCalendarId($principal['uri']);
        if (!$calendarId) {
            return false; // No calendar = no conflicts
        }

        try {
            $times = $this->busyTimes($message->message, time());

            return $times && $this->isBusyAt($calendarId, $times, $message->uid);
        } catch (\Exception $e) {
            error_log("[ResourceAutoSchedulePlugin] Conflict check failed: " . $e->getMessage());
            return true;
        }
    }

    /**
     * List the times of an event that overlap a period and need the resource.
     *
     * Cancelled and transparent dates do not need the resource. An override
     * replaces the date of its RECURRENCE-ID. By default, the period ends one
     * year after the first time that the method finds.
     *
     * @return list<array{int, int}> start and end timestamps
     */
    private function busyTimes(VCalendar $vcalendar, int $from, ?int $until = null): array
    {
        $vevents = $vcalendar->select('VEVENT');
        $overridden = [];
        foreach ($vevents as $vevent) {
            if (isset($vevent->{'RECURRENCE-ID'})) {
                $overridden[$vevent->{'RECURRENCE-ID'}->getDateTime()->getTimestamp()] = true;
            }
        }

        $times = [];
        foreach ($vevents as $vevent) {
            if ($this->isCancelledEvent($vevent) || strtoupper((string)$vevent->TRANSP) === 'TRANSPARENT') {
                continue;
            }
            $isOverride = isset($vevent->{'RECURRENCE-ID'});
            $duration = $this->duration($vevent);
            foreach ($this->iterators($vevent) as $dates) {
                $mayBeUnordered = isset($vevent->RDATE) && !$dates->isInfinite();
                for (; $dates->valid(); $dates->next()) {
                    $date = $dates->getDtStart();
                    $start = $date->getTimestamp();
                    if ($until !== null && $start >= $until) {
                        if ($mayBeUnordered) {
                            continue;
                        }
                        break;
                    }
                    $end = $date->add($duration)->getTimestamp();
                    if ($end <= $from || (!$isOverride && isset($overridden[$start]))) {
                        continue;
                    }
                    $times[] = [$start, $end];
                    $until ??= strtotime('+1 year', max($start, $from));
                }
            }
        }
        return $times;
    }

    /**
     * Return the iterators that together give all the dates of one VEVENT.
     *
     * EventIterator skips the date of a RECURRENCE-ID, so remove this property
     * from an override. It ignores the RRULE of an event with an RDATE, so the
     * rule has its own iterator.
     *
     * @return list<EventIterator>
     */
    private function iterators(VEvent $vevent): array
    {
        if (isset($vevent->{'RECURRENCE-ID'})) {
            $vevent = clone $vevent;
            $vevent->remove('RECURRENCE-ID');
        }
        $vevents = [$vevent];
        if (isset($vevent->RRULE, $vevent->RDATE)) {
            $rule = clone $vevent;
            $rule->remove('RDATE');
            $vevents[] = $rule;
        }

        $iterators = [];
        foreach ($vevents as $source) {
            try {
                $iterators[] = new EventIterator($source);
            } catch (NoInstancesException) {
                // The event has no dates, for example when all are deleted.
            }
        }
        return $iterators;
    }

    /**
     * Return the duration of an event.
     *
     * A DTEND gives an exact number of seconds. A DURATION in days ends at the
     * same local time, also when the clock changes. EventIterator::getDtEnd()
     * is wrong in these cases.
     */
    private function duration(VEvent $vevent): \DateInterval
    {
        if (isset($vevent->DURATION)) {
            return $vevent->DURATION->getDateInterval();
        }
        if (!isset($vevent->DTEND)) {
            return new \DateInterval($vevent->DTSTART->hasTime() ? 'PT0S' : 'P1D');
        }
        $seconds = $vevent->DTEND->getDateTime()->getTimestamp() - $vevent->DTSTART->getDateTime()->getTimestamp();
        return new \DateInterval('PT' . max(0, $seconds) . 'S');
    }

    /**
     * Get the resource's default calendar ID.
     *
     * @param string $principalUri
     * @return array|null [calendarId, instanceId] pair or null
     */
    private function getResourceCalendarId($principalUri)
    {
        $calendars = $this->caldavBackend->getCalendarsForUser($principalUri);
        if (!empty($calendars)) {
            return $calendars[0]['id'];
        }
        return null;
    }

    /**
     * Check if an event of the calendar overlaps one of the times.
     *
     * @param array|int $calendarId [calendarId, instanceId] or calendarId
     * @param non-empty-list<array{int, int}> $times
     * @param string|null $excludeUid UID to exclude (for updates)
     */
    private function isBusyAt($calendarId, array $times, ?string $excludeUid): bool
    {
        $starts = array_column($times, 0);
        $ends = array_column($times, 1);

        $from = min($starts);
        $until = max($ends);

        // SabreDAV stores the range from the first to the last date of an
        // event. This range can miss a moved date, an RDATE, and the dates of a
        // file without a master. Its end can be too early when the clock
        // changes, so the query adds one day.
        $stmt = $this->pdo->prepare(
            'SELECT calendardata FROM calendarobjects'
            . ' WHERE calendarid = ? AND uid IS DISTINCT FROM ?'
            . " AND (position('RECURRENCE-ID'::bytea IN calendardata) > 0"
            . " OR position('RDATE'::bytea IN calendardata) > 0 OR EXISTS ("
            . '   SELECT 1 FROM unnest(CAST(? AS bigint[]), CAST(? AS bigint[])) AS busy(starts, ends)'
            . '   WHERE firstoccurence < busy.ends AND lastoccurence + 86400 > busy.starts))'
        );
        $stmt->execute([
            is_array($calendarId) ? $calendarId[0] : $calendarId,
            $excludeUid,
            '{' . implode(',', $starts) . '}',
            '{' . implode(',', $ends) . '}',
        ]);

        while (($data = $stmt->fetchColumn()) !== false) {
            $vcalendar = Reader::read($data);
            try {
                if (!isset($vcalendar->VEVENT)) {
                    return true;
                }
                foreach ($this->busyTimes($vcalendar, $from, $until) as [$start, $end]) {
                    foreach ($times as [$newStart, $newEnd]) {
                        if ($start < $newEnd && $end > $newStart) {
                            return true;
                        }
                    }
                }
            } finally {
                $vcalendar->destroy();
            }
        }
        return false;
    }

    private function isCancelledEvent(VEvent $vevent): bool
    {
        return strtoupper((string)$vevent->STATUS) === 'CANCELLED';
    }

    /**
     * Accept the invitation.
     *
     * @param Message $message
     */
    private function acceptInvitation(Message $message)
    {
        $message->scheduleStatus = '1.2;Scheduling message delivered (auto-accepted)';

        // Update PARTSTAT in the delivered calendar object
        $this->updatePartstat($message, 'ACCEPTED');
        $this->recordAnswer($message, 'ACCEPTED');
    }

    /**
     * Decline the invitation.
     *
     * @param Message $message
     * @param string $reason
     */
    private function declineInvitation(Message $message, $reason = '')
    {
        $message->scheduleStatus = '3.0;Scheduling message declined' . ($reason ? ": $reason" : '');

        // Update PARTSTAT in the delivered calendar object
        $this->updatePartstat($message, 'DECLINED');
        $this->recordAnswer($message, 'DECLINED');
    }

    /**
     * Update the PARTSTAT of the resource attendee in the iTIP message.
     *
     * @param Message $message
     * @param string $partstat ACCEPTED, DECLINED, etc.
     */
    private function updatePartstat(Message $message, $partstat)
    {
        if (!$message->message) {
            return;
        }

        $recipientEmail = $this->extractEmail($message->recipient);
        if (!$recipientEmail) {
            return;
        }

        foreach ($message->message->VEVENT as $vevent) {
            if (!isset($vevent->ATTENDEE)) {
                continue;
            }
            foreach ($vevent->ATTENDEE as $attendee) {
                $email = $this->extractEmail((string)$attendee);
                if ($email === $recipientEmail) {
                    $attendee['PARTSTAT'] = $partstat;
                }
            }
        }
    }

    private function recordAnswer(Message $message, string $partstat): void
    {
        $this->answers[$message->recipient] = [$partstat, $message->significantChange];
    }

    /**
     * Remove the acceptance of a resource that did not get the booking.
     */
    public function checkDelivery(Message $message): void
    {
        if (isset($this->answers[$message->recipient]) && !str_starts_with((string) $message->scheduleStatus, '1.2')) {
            $this->answers[$message->recipient] = ['NEEDS-ACTION', true];
        }
    }

    /**
     * Write the recorded answers in the event of the organizer.
     *
     * A resource that does not accept keeps its previous answer when the update
     * is not significant and needs the same times, because its booking does not
     * change. The client can send any PARTSTAT, so this answer comes from the
     * stored event.
     *
     * @return bool true if a resource answered
     */
    public function writeAnswers(VCalendar $event, ?VCalendar $stored = null): bool
    {
        $answers = $this->answers;
        $this->answers = [];
        foreach ($answers as $address => [$partstat, $isSignificant]) {
            $keepsAnswer = 'ACCEPTED' !== $partstat && !$isSignificant
                && $stored && $this->needsSameTimes($event, $stored, $address);
            $previous = $keepsAnswer ? $this->attendees($stored, $address) : [];
            foreach ($this->attendees($event, $address) as $id => $attendee) {
                $answer = strtoupper((string) ($previous[$id]['PARTSTAT'] ?? ''));
                // An event from an older version has no answer to keep.
                $attendee['PARTSTAT'] = in_array($answer, ['', 'NEEDS-ACTION'], true) ? $partstat : $answer;
            }
        }
        return (bool) $answers;
    }

    /**
     * Write only the acceptances, after the reply of a guest.
     *
     * The request has the organization of the guest, so a resource can refuse
     * it. The booking does not change.
     */
    public function writeAcceptances(VCalendar $event): void
    {
        $this->answers = array_filter($this->answers, fn ($answer) => 'ACCEPTED' === $answer[0]);
        $this->writeAnswers($event);
    }

    /**
     * Compare the times of the VEVENTs that invite the resource.
     *
     * SabreDAV does not treat a change of TRANSP or TZID as significant, but it
     * can move the event to a busy time.
     */
    private function needsSameTimes(VCalendar $event, VCalendar $stored, string $address): bool
    {
        $now = time();
        try {
            $times = $this->busyTimes($this->invitations($event, $address), $now);
            $storedTimes = $this->busyTimes($this->invitations($stored, $address), $now);
        } catch (\Exception $e) {
            error_log("[ResourceAutoSchedulePlugin] Time comparison failed: " . $e->getMessage());
            return false;
        }
        sort($times);
        sort($storedTimes);
        return $times === $storedTimes;
    }

    /** Return a copy of the event with only the VEVENTs that invite the address. */
    private function invitations(VCalendar $event, string $address): VCalendar
    {
        $invited = $this->attendees($event, $address);
        $copy = clone $event;
        foreach ($copy->select('VEVENT') as $vevent) {
            if (!isset($invited[(string) ($vevent->{'RECURRENCE-ID'} ?? 'master')])) {
                $copy->remove($vevent);
            }
        }
        return $copy;
    }

    /**
     * @return array<string, Property> the attendee with this address in each
     *                                 VEVENT, by RECURRENCE-ID or 'master'
     */
    private function attendees(VCalendar $event, string $address): array
    {
        $attendees = [];
        foreach ($event->select('VEVENT') as $vevent) {
            foreach ($vevent->select('ATTENDEE') as $attendee) {
                if ($attendee->getNormalizedValue() === $address) {
                    $attendees[(string) ($vevent->{'RECURRENCE-ID'} ?? 'master')] = $attendee;
                }
            }
        }
        return $attendees;
    }

    public function getPluginInfo()
    {
        return [
            'name' => $this->getPluginName(),
            'description' => 'Auto-scheduling for resource principals (rooms, equipment)',
        ];
    }
}
