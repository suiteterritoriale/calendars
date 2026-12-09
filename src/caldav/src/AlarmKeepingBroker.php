<?php
/**
 * iTIP broker that keeps the alarms of an attendee copy.
 *
 * An update from the organizer replaces all the components of the copy, so
 * the alarms of the attendee go away. This broker gives each event of the
 * update the alarms of the matching event of the copy, also when the copy
 * has no alarm. The events match by RECURRENCE-ID. A new occurrence takes
 * the alarms of the master of the copy.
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
        if (!$alarms) {
            return $result;
        }

        foreach ($result->select('VEVENT') as $vevent) {
            $kept = $alarms[$this->recurrenceKey($vevent)] ?? $alarms[''] ?? null;
            if (null === $kept) {
                continue;
            }
            foreach ($vevent->select('VALARM') as $alarm) {
                $vevent->remove($alarm);
            }
            foreach ($kept as $alarm) {
                $vevent->add(clone $alarm);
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
