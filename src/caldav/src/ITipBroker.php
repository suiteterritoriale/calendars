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
 * The STATUS of the master tells if the meeting is cancelled. Without a
 * master, the meeting is cancelled when all its occurrences are cancelled.
 * SabreDAV uses the last STATUS in the file, so its result depends on the
 * order of the events.
 *
 * A guest of only cancelled occurrences gets a cancellation. The other guests
 * get an update, and can reply. A guest of only some occurrences gets one
 * cancellation for each occurrence, with its own title and time.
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
        $eventInfo = $this->withoutCancelledInvitations($eventInfo);
        $oldEventInfo = $this->withoutCancelledInvitations($oldEventInfo);
        $messages = [];
        foreach (parent::parseEventForOrganizer($calendar, $eventInfo, $oldEventInfo) as $message) {
            // The guest knows the occurrences of the old version.
            $known = isset($oldEventInfo['attendees'][$message->recipient]) ? $oldEventInfo : $eventInfo;
            array_push($messages, ...$this->splitCancellation($message, $known));
        }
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
        $cancelled = isset($instances['master'])
            ? $this->isCancelled($instances['master'])
            : array_all($instances, $this->isCancelled(...));
        $eventInfo['status'] = $cancelled ? 'CANCELLED' : null;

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
     * Keep the guests that have an active occurrence.
     *
     * SabreDAV sends a cancellation to a guest that is in the old version of
     * the meeting but not in the new version.
     */
    private function withoutCancelledInvitations(array $eventInfo): array
    {
        $cancelled = array_filter($eventInfo['instances'] ?? [], $this->isCancelled(...));
        if (!$cancelled) {
            return $eventInfo;
        }
        $eventInfo['attendees'] = array_filter(
            $eventInfo['attendees'],
            fn ($attendee) => (bool) array_diff_key($attendee['instances'], $cancelled)
        );
        return $eventInfo;
    }

    /**
     * Make one cancellation for each active occurrence of the guest.
     *
     * SabreDAV writes the title and the time of the first event of the file,
     * and no RECURRENCE-ID. This is correct only for a guest of the master.
     *
     * @return list<Message>
     */
    private function splitCancellation(Message $message, array $eventInfo): array
    {
        $invited = $eventInfo['attendees'][$message->recipient]['instances'] ?? [];
        if ('CANCEL' !== $message->method || !$invited || isset($invited['master'])) {
            return [$message];
        }

        $messages = [];
        foreach (array_intersect_key($eventInfo['instances'], $invited) as $occurrence) {
            if ($this->isCancelled($occurrence)) {
                continue;
            }
            $split = clone $message;
            $split->message = clone $message->message;
            foreach (['SUMMARY', 'DTSTART', 'DTEND', 'DURATION', 'RECURRENCE-ID'] as $name) {
                $split->message->VEVENT->remove($name);
                foreach ($occurrence->select($name) as $property) {
                    $split->message->VEVENT->add(clone $property);
                }
            }
            $messages[] = $split;
        }
        return $messages;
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
