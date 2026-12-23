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
        $messages = parent::parseEventForOrganizer($calendar, $eventInfo, $oldEventInfo);
        if (HiddenGuestList::isHidden($calendar)) {
            foreach ($messages as $message) {
                HiddenGuestList::filterMessage($message->message, $message->recipient, $eventInfo['organizer']);
            }
        }
        return $messages;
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
