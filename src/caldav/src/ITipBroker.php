<?php
/**
 * iTIP broker of the app.
 *
 * A change to SUMMARY, LOCATION, DESCRIPTION or URL is also significant.
 * A significant change can send an email update to the attendees. The
 * changes that SabreDAV treats as significant by default stay significant.
 * The app keeps the visio link in URL.
 *
 * An update from the organizer replaces all the components of the attendee
 * copy, so the alarms of the attendee go away. This broker gives each event
 * of the update the alarms of the matching event of the copy, also when the
 * copy has no alarm. The events match by the instant of RECURRENCE-ID. A new
 * occurrence takes the alarms of the master of the copy, if the copy has a
 * master.
 *
 * One cancelled occurrence does not cancel the series. SabreDAV reads the
 * last STATUS of the file as the status of the meeting. This broker reads the
 * STATUS of the master. Without a master, the meeting is cancelled when all its
 * occurrences are cancelled. The attendees that still have an active occurrence
 * get an update, and can reply.
 *
 * When the meeting hides its guest list, each message to a guest lists
 * only this guest among the people (see HiddenGuestList). A change of this
 * setting alone is not significant: it sends no email, but the local
 * delivery still updates the copies of the guests on this server. The
 * alarms that the copy keeps lose the addresses that the guest must not
 * see.
 */

namespace Calendars\SabreDav;

use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\ITip\Broker;
use Sabre\VObject\ITip\Message;

class ITipBroker extends Broker
{
    public function __construct()
    {
        array_push($this->significantChangeProperties, 'SUMMARY', 'LOCATION', 'DESCRIPTION', 'URL');
    }

    protected function parseEventForOrganizer(VCalendar $calendar, array $eventInfo, array $oldEventInfo)
    {
        $messages = parent::parseEventForOrganizer(
            $calendar,
            $this->withoutCancelledInvitations($eventInfo),
            $this->withoutCancelledInvitations($oldEventInfo)
        );
        if (HiddenGuestList::isHidden($calendar)) {
            foreach ($messages as $message) {
                HiddenGuestList::filterMessage($message->message, $message->recipient, $eventInfo['organizer']);
            }
        }
        return $messages;
    }

    protected function parseEventInfo(?VCalendar $calendar = null)
    {
        $eventInfo = parent::parseEventInfo($calendar);
        $instances = $eventInfo['instances'];
        $active = array_filter(
            isset($instances['master']) ? [$instances['master']] : $instances,
            fn ($vevent) => !$this->isCancelled($vevent)
        );
        $eventInfo['status'] = $active ? null : 'CANCELLED';
        // SabreDAV stores the time range of the first event of a message. The
        // master must come first, so that the range includes the full series.
        foreach ($eventInfo['attendees'] as &$attendee) {
            if (isset($attendee['instances']['master'])) {
                $attendee['instances'] = ['master' => $attendee['instances']['master']] + $attendee['instances'];
            }
        }
        unset($attendee);
        return $eventInfo;
    }

    /**
     * Remove the attendees that have only cancelled occurrences. They get a
     * CANCEL message.
     */
    private function withoutCancelledInvitations(array $eventInfo): array
    {
        $cancelled = array_filter($eventInfo['instances'] ?? [], $this->isCancelled(...));
        $eventInfo['attendees'] = array_filter(
            $eventInfo['attendees'],
            fn ($attendee) => (bool) array_diff_key($attendee['instances'], $cancelled)
        );
        return $eventInfo;
    }

    private function isCancelled(VEvent $vevent): bool
    {
        return 'CANCELLED' === strtoupper((string) $vevent->STATUS);
    }

    protected function processMessageRequest(Message $itipMessage, ?VCalendar $existingObject = null)
    {
        $alarms = [];
        foreach ($existingObject?->select('VEVENT') ?? [] as $vevent) {
            $alarms[$this->recurrenceKey($vevent)] = array_map(
                fn ($alarm) => clone $alarm,
                $vevent->select('VALARM')
            );
        }

        $result = parent::processMessageRequest($itipMessage, $existingObject);
        if (!$alarms) {
            return $result;
        }

        $hidden = HiddenGuestList::isHidden($itipMessage->message);
        foreach ($result->select('VEVENT') as $vevent) {
            $kept = $alarms[$this->recurrenceKey($vevent)] ?? $alarms[''] ?? null;
            if (null === $kept) {
                continue;
            }
            $vevent->remove('VALARM');
            foreach ($kept as $alarm) {
                $vevent->add(clone $alarm);
            }
            // The copy can hold an EMAIL alarm of the organizer from a time
            // when the list was visible.
            if ($hidden) {
                HiddenGuestList::filterAlarms($vevent, $itipMessage->recipient, $itipMessage->sender);
            }
        }
        return $result;
    }

    private function recurrenceKey(VEvent $vevent): string
    {
        if (!isset($vevent->{'RECURRENCE-ID'})) {
            return '';
        }
        return $vevent->{'RECURRENCE-ID'}->getDateTime()->format('U');
    }
}
