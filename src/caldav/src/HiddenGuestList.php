<?php
/**
 * Hidden guest list of a meeting.
 *
 * With X-JMAP-HIDE-ATTENDEES:TRUE on a VEVENT, each guest gets an
 * invitation that lists only the organizer, the rooms and resources, and
 * this guest. The name comes from the hideAttendees property of JMAP
 * Calendars.
 *
 * A guest who can read the calendar of the organizer only because it is a
 * guest sees the event as its invitation shows it (see
 * SharedCalendarPrivacyPlugin).
 *
 * Thunderbird stores the same choice in X-MOZ-SEND-INVITATIONS-UNDISCLOSED,
 * but only when it sends the invitations itself, so not on this server. An
 * import converts it (see InternalApiPlugin).
 */

namespace Calendars\SabreDav;

use Sabre\VObject\Component;
use Sabre\VObject\Component\VCalendar;

final class HiddenGuestList
{
    public const PROPERTY = 'X-JMAP-HIDE-ATTENDEES';

    public const THUNDERBIRD_PROPERTY = 'X-MOZ-SEND-INVITATIONS-UNDISCLOSED';

    private const VISIBLE_CUTYPES = ['ROOM', 'RESOURCE'];

    /**
     * Tells if a VEVENT of the calendar hides the guest list.
     */
    public static function isHidden(VCalendar $calendar): bool
    {
        return (bool) self::hiddenUids($calendar);
    }

    /**
     * Gives the UIDs of the meetings of the calendar that hide their guest
     * list, as keys. A meeting hides it when any of its VEVENTs does.
     *
     * @return array<string, true>
     */
    public static function hiddenUids(VCalendar $calendar): array
    {
        $uids = [];
        foreach ($calendar->select('VEVENT') as $vevent) {
            if (self::isTrue($vevent, self::PROPERTY)) {
                $uids[(string) $vevent->UID] = true;
            }
        }
        return $uids;
    }

    /**
     * Replaces the Thunderbird property of each VEVENT of an imported
     * calendar: TRUE becomes X-JMAP-HIDE-ATTENDEES:TRUE, FALSE is dropped.
     */
    public static function convertThunderbirdProperty(VCalendar $calendar): void
    {
        foreach ($calendar->select('VEVENT') as $vevent) {
            if (!isset($vevent->{self::THUNDERBIRD_PROPERTY})) {
                continue;
            }
            $hidden = self::isTrue($vevent, self::THUNDERBIRD_PROPERTY);
            $vevent->remove(self::THUNDERBIRD_PROPERTY);
            if ($hidden) {
                $vevent->remove(self::PROPERTY);
                $vevent->add(self::PROPERTY, 'TRUE');
            }
        }
    }

    /**
     * Removes from the message the attendees that the recipient must not
     * see. The recipient, the organizer and the rooms and resources stay.
     */
    public static function filterMessage(VCalendar $message, string $recipient, ?string $organizer): void
    {
        foreach ($message->select('VEVENT') as $vevent) {
            self::filterEvent($vevent, $recipient, $organizer);
        }
    }

    /**
     * Removes from the event the attendees that the viewer must not see.
     *
     * An EMAIL alarm lists in ATTENDEE the people it emails. Such an alarm
     * keeps only the visible addresses, and goes away if none is left.
     */
    public static function filterEvent(Component $event, string $viewer, ?string $organizer): void
    {
        $kept = array_filter([self::address($viewer), $organizer ? self::address($organizer) : null]);
        self::removeHiddenAttendees($event, $kept);
        foreach ($event->select('VALARM') as $alarm) {
            self::removeHiddenAttendees($alarm, $kept);
            if (!isset($alarm->ATTENDEE)
                && strtoupper(trim((string) ($alarm->ACTION ?? ''))) === 'EMAIL'
            ) {
                $event->remove($alarm);
            }
        }
    }

    private static function removeHiddenAttendees(Component $component, array $kept): void
    {
        foreach ($component->select('ATTENDEE') as $attendee) {
            $cutype = strtoupper((string) ($attendee['CUTYPE'] ?? ''));
            if (in_array(self::address($attendee->getValue()), $kept, true)
                || in_array($cutype, self::VISIBLE_CUTYPES, true)
            ) {
                continue;
            }
            $component->remove($attendee);
        }
    }

    private static function isTrue(Component $component, string $name): bool
    {
        foreach ($component->select($name) as $property) {
            if (strtoupper(trim((string) $property->getValue())) === 'TRUE') {
                return true;
            }
        }
        return false;
    }

    private static function address(string $value): string
    {
        return strtolower(preg_replace('/^mailto:/i', '', trim($value)));
    }
}
