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
use Sabre\VObject\Property;

final class HiddenGuestList
{
    public const PROPERTY = 'X-JMAP-HIDE-ATTENDEES';

    public const THUNDERBIRD_PROPERTY = 'X-MOZ-SEND-INVITATIONS-UNDISCLOSED';

    private const VISIBLE_CUTYPES = ['ROOM', 'RESOURCE'];

    /** Parameters of ATTENDEE whose values are addresses of other people. */
    private const ADDRESS_PARAMETERS = ['DELEGATED-FROM', 'DELEGATED-TO', 'MEMBER'];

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
     *
     * Each VEVENT gets the property: the message can hold only the
     * occurrences of the recipient, without the VEVENT that has it.
     */
    public static function filterMessage(VCalendar $message, string $recipient, ?string $organizer): void
    {
        foreach ($message->select('VEVENT') as $vevent) {
            if (!self::isTrue($vevent, self::PROPERTY)) {
                $vevent->remove(self::PROPERTY);
                $vevent->add(self::PROPERTY, 'TRUE');
            }
            self::filterEvent($vevent, $recipient, $organizer);
        }
    }

    /**
     * Removes from the event the attendees that the viewer must not see.
     *
     * The attendees that stay keep, in DELEGATED-FROM, DELEGATED-TO and
     * MEMBER, only the visible addresses.
     */
    public static function filterEvent(Component $event, string $viewer, ?string $organizer): void
    {
        self::removeHiddenAttendees($event, self::keptAddresses($viewer, $organizer));
        self::filterAlarms($event, $viewer, $organizer);
    }

    /**
     * Removes from the alarms of the event the addresses that the viewer
     * must not see.
     *
     * An EMAIL alarm lists in ATTENDEE the people it emails. Such an alarm
     * keeps only the visible addresses, and goes away if none is left.
     */
    public static function filterAlarms(Component $event, string $viewer, ?string $organizer): void
    {
        $kept = self::keptAddresses($viewer, $organizer);
        $visible = $kept;
        foreach ($event->select('ATTENDEE') as $attendee) {
            if (self::isVisible($attendee, $kept)) {
                $visible[] = self::address($attendee->getValue());
            }
        }
        foreach ($event->select('VALARM') as $alarm) {
            self::removeHiddenAttendees($alarm, $kept, $visible);
            if (!isset($alarm->ATTENDEE)
                && strtoupper(trim((string) ($alarm->ACTION ?? ''))) === 'EMAIL'
            ) {
                $event->remove($alarm);
            }
        }
    }

    private static function keptAddresses(string $viewer, ?string $organizer): array
    {
        return array_values(array_filter([self::address($viewer), $organizer ? self::address($organizer) : null]));
    }

    /**
     * Removes the attendees that are not visible, then the hidden addresses
     * from the parameters of the others.
     *
     * @param array|null $visible Addresses allowed in the parameters. By
     *                            default, the attendees that stay.
     */
    private static function removeHiddenAttendees(Component $component, array $kept, ?array $visible = null): void
    {
        $staying = [];
        foreach ($component->select('ATTENDEE') as $attendee) {
            if (self::isVisible($attendee, $kept)) {
                $staying[] = $attendee;
                continue;
            }
            $component->remove($attendee);
        }

        $visible ??= array_merge($kept, array_map(fn ($a) => self::address($a->getValue()), $staying));
        foreach ($staying as $attendee) {
            self::removeHiddenParameterValues($attendee, $visible);
        }
    }

    private static function isVisible(Property $attendee, array $kept): bool
    {
        $cutype = strtoupper((string) ($attendee['CUTYPE'] ?? ''));
        return in_array(self::address($attendee->getValue()), $kept, true)
            || in_array($cutype, self::VISIBLE_CUTYPES, true);
    }

    /**
     * Keeps only the visible addresses in the parameters that name other
     * people. A parameter with no visible address left goes away.
     */
    private static function removeHiddenParameterValues(Property $attendee, array $visible): void
    {
        foreach (self::ADDRESS_PARAMETERS as $name) {
            if (!isset($attendee[$name])) {
                continue;
            }
            $values = $attendee[$name]->getParts();
            $shown = array_values(array_filter(
                $values,
                fn ($value) => in_array(self::address((string) $value), $visible, true)
            ));
            if (!$shown) {
                unset($attendee[$name]);
            } elseif (count($shown) !== count($values)) {
                $attendee[$name] = $shown;
            }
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
