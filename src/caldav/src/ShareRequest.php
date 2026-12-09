<?php
/**
 * ShareRequest - CS:share request body that also reads LS:share-access.
 *
 * Each sharee of a CS:set gets the share access level in its properties,
 * under ShareAccessPlugin::SHARE_ACCESS_PROP. The value is "freebusy",
 * "admin" or null. AuditCalDAVBackend::updateInvites stores it in the same
 * transaction as the share.
 */

namespace Calendars\SabreDav;

use Sabre\CalDAV\Plugin as CalDAVPlugin;
use Sabre\CalDAV\Xml\Request\Share;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\DAV\Xml\Element\Sharee;
use Sabre\Xml\Element\KeyValue;
use Sabre\Xml\Reader;

class ShareRequest extends Share
{
    public static function xmlDeserialize(Reader $reader)
    {
        $cs = '{' . CalDAVPlugin::NS_CALENDARSERVER . '}';
        $elems = $reader->parseGetElements([
            $cs . 'set' => KeyValue::class,
            $cs . 'remove' => KeyValue::class,
        ]);

        $sharees = [];
        foreach ($elems as $elem) {
            $value = $elem['value'];
            if ($elem['name'] === $cs . 'remove') {
                $sharees[] = new Sharee([
                    'href' => $value['{DAV:}href'],
                    'access' => SharingPlugin::ACCESS_NOACCESS,
                ]);
                continue;
            }
            if ($elem['name'] !== $cs . 'set') {
                continue;
            }

            $properties = [ShareAccessPlugin::SHARE_ACCESS_PROP => self::level($value)];
            if (isset($value[$cs . 'common-name'])) {
                $properties['{DAV:}displayname'] = $value[$cs . 'common-name'];
            }
            $sharees[] = new Sharee([
                'href' => $value['{DAV:}href'],
                'properties' => $properties,
                'access' => array_key_exists($cs . 'read-write', $value)
                    ? SharingPlugin::ACCESS_READWRITE
                    : SharingPlugin::ACCESS_READ,
                'comment' => $value[$cs . 'summary'] ?? null,
            ]);
        }

        return new self($sharees);
    }

    /**
     * Return the level of a CS:set. A missing, empty or unknown level
     * gives null.
     */
    private static function level(array $set): ?string
    {
        $level = trim((string) ($set[ShareAccessPlugin::SHARE_ACCESS_PROP] ?? ''));
        return in_array($level, ShareAccessPlugin::ALLOWED_LEVELS, true) ? $level : null;
    }
}
