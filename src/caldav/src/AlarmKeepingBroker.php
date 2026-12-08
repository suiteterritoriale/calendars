<?php
/**
 * iTIP broker that keeps the alarms of an attendee copy.
 *
 * An update from the organizer replaces all the components of the copy, so
 * the alarms that the attendee added go away. This broker puts them back in
 * each event of the update that has no alarm. The events match by
 * RECURRENCE-ID.
 */

namespace Calendars\SabreDav;

use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\ITip\Broker;
use Sabre\VObject\ITip\Message;

class AlarmKeepingBroker extends Broker
{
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

        foreach ($result->select('VEVENT') as $vevent) {
            if (isset($vevent->VALARM)) {
                continue;
            }
            foreach ($alarms[$this->recurrenceKey($vevent)] ?? [] as $alarm) {
                $vevent->add($alarm);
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
