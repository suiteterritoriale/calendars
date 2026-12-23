<?php
/**
 * ReshareableCalendar - A sharee instance that a read-write sharee can share.
 *
 * SabreDAV gives the {DAV:}share privilege only to the owner. This class
 * also gives it to the sharee of the instance when the sharee has
 * read-write access. Then the standard CS:share flow works on the
 * instance of the sharee.
 */

namespace Calendars\SabreDav;

use Sabre\CalDAV\SharedCalendar;
use Sabre\DAV\Sharing\Plugin as SPlugin;

class ReshareableCalendar extends SharedCalendar
{
    public function getACL()
    {
        $acl = parent::getACL();

        if ($this->getShareAccess() !== SPlugin::ACCESS_READWRITE) {
            return $acl;
        }

        $acl[] = [
            'privilege' => '{DAV:}share',
            'principal' => $this->calendarInfo['principaluri'],
            'protected' => true,
        ];
        $acl[] = [
            'privilege' => '{DAV:}share',
            'principal' => $this->calendarInfo['principaluri'] . '/calendar-proxy-write',
            'protected' => true,
        ];

        return $acl;
    }
}
