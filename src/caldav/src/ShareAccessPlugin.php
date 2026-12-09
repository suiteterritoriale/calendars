<?php
/**
 * ShareAccessPlugin - Custom per-share access level extension for CalDAV.
 *
 * Extends CalDAV sharing with a per-share access level property in the
 * La Suite namespace ({http://lasuite.numerique.gouv.fr/ns/}). This enables
 * freebusy-only shares: the share uses standard CS:read access, but a
 * custom LS:share-access element signals that the server should strip
 * event details (enforced by SharedCalendarPrivacyPlugin).
 *
 * Protocol extension:
 *
 *   CS:share POST request (setting a freebusy share):
 *     <CS:set>
 *       <D:href>mailto:user@example.com</D:href>
 *       <LS:share-access xmlns:LS="http://lasuite.numerique.gouv.fr/ns/">
 *         freebusy
 *       </LS:share-access>
 *       <CS:read/>
 *     </CS:set>
 *
 *   PROPFIND response on the shared calendar instance:
 *     <LS:share-access>freebusy</LS:share-access>
 *
 * Storage: calendarinstances.share_access_level column. ShareRequest reads
 * the level and AuditCalDAVBackend::updateInvites stores it with the share.
 *
 * This deliberately avoids CS:summary (a human-readable field in the
 * CalendarServer spec) to keep the standard protocol clean and prevent
 * internal markers from leaking to third-party CalDAV clients.
 */

namespace Calendars\SabreDav;

use Sabre\CalDAV\ICalendar;
use Sabre\DAV\INode;
use Sabre\DAV\PropFind;
use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;
use Sabre\Xml\Element\XmlFragment;

class ShareAccessPlugin extends ServerPlugin
{
    /** La Suite namespace */
    const LS_NS = 'http://lasuite.numerique.gouv.fr/ns/';

    /** Custom DAV property on the sharee's calendar instance: their access level */
    const SHARE_ACCESS_PROP = '{http://lasuite.numerique.gouv.fr/ns/}share-access';

    /**
     * Allowlist of valid share_access_level values.
     *
     * Anything outside this set is coerced to ``null`` before being
     * persisted. The column is consumed by ``SharedCalendarPrivacyPlugin``
     * (which checks ``=== 'freebusy'`` to enable the freebusy filter)
     * and by the frontend ``parseSharePrivilege`` helper (which maps
     * both ``'freebusy'`` and ``'admin'`` to UI badges riding on top of
     * the standard CalDAV access levels). Storing arbitrary attacker-
     * supplied strings would let a future reader misinterpret them —
     * harden at write time so the column can never carry surprises.
     */
    const ALLOWED_LEVELS = ['freebusy', 'admin'];

    /** Custom DAV property: the owner principal's type (e.g., "MAILBOX").
     *  Injected into calendarInfo by CustomCalendarHome, read here via propFind.
     *  Zero extra DB queries — the value is cached in calendarInfo at load time. */
    const OWNER_TYPE_PROP = '{http://lasuite.numerique.gouv.fr/ns/}calendar-owner-type';

    /**
     * Custom DAV property on the owner's calendar: map of sharee hrefs to
     * access levels. Allows the owner's sharing UI to distinguish freebusy
     * from read without querying each sharee's instance.
     *
     * Serialized as XML:
     *   <LS:share-access-map>
     *     <LS:sharee href="mailto:user@example.com" access="freebusy"/>
     *   </LS:share-access-map>
     */
    const SHARE_ACCESS_MAP_PROP = '{http://lasuite.numerique.gouv.fr/ns/}share-access-map';

    /**
     * Custom DAV property on a calendar instance: "true" when the mailbox
     * ACL sync manages this instance.
     */
    const SYNC_MANAGED_PROP = '{http://lasuite.numerique.gouv.fr/ns/}calendar-sync-managed';

    /** @var \PDO */
    private $pdo;

    /** @var Server */
    protected $server;

    public function __construct(\PDO $pdo)
    {
        $this->pdo = $pdo;
    }

    public function getPluginName()
    {
        return 'share-access';
    }

    public function initialize(Server $server)
    {
        $this->server = $server;
        // CalDAV\SharingPlugin registers its own parser first. This one
        // also reads LS:share-access.
        $server->xml->elementMap['{http://calendarserver.org/ns/}share'] = ShareRequest::class;
        $server->on('propFind', [$this, 'propFindShareAccess'], 200);
        $server->on('propFind', [$this, 'propFindShareAccessMap'], 200);
        $server->on('propFind', [$this, 'propFindOwnerType'], 200);
        $server->on('propFind', [$this, 'propFindSyncManaged'], 200);
        // Priority 90: run before PropertyStorage (default 100) so a
        // PROPPATCH on our LS properties is rejected instead of being
        // silently persisted as a dead property. These properties are
        // server-computed (read from calendarinstances / calendarInfo);
        // allowing arbitrary writes would plant stale values for any
        // future reader that consults PropertyStorage.
        $server->on('propPatch', [$this, 'propPatchProtect'], 90);
    }

    /**
     * Reject client writes to the LS share-access family of properties.
     */
    public function propPatchProtect($path, \Sabre\DAV\PropPatch $propPatch)
    {
        foreach ([
            self::SHARE_ACCESS_PROP,
            self::SHARE_ACCESS_MAP_PROP,
            self::OWNER_TYPE_PROP,
            self::SYNC_MANAGED_PROP,
        ] as $prop) {
            $propPatch->handle($prop, function () {
                return 403;
            });
        }
    }

    /**
     * Expose the share access level as a custom DAV property.
     *
     * Property: {http://lasuite.numerique.gouv.fr/ns/}share-access
     * Value: "freebusy" (or null if not set)
     */
    public function propFindShareAccess(PropFind $propFind, INode $node)
    {
        if (!$node instanceof ICalendar) {
            return;
        }

        $propFind->handle(self::SHARE_ACCESS_PROP, function () use ($node) {
            try {
                $reflection = new \ReflectionObject($node);
                if (!$reflection->hasProperty('calendarInfo')) {
                    return null;
                }
                $prop = $reflection->getProperty('calendarInfo');
                $info = $prop->getValue($node);

                // calendarInfo['id'] is [calendarId, instanceId] in SabreDAV
                $instanceId = is_array($info['id']) ? ($info['id'][1] ?? null) : null;
                if (!$instanceId) {
                    return null;
                }

                $stmt = $this->pdo->prepare(
                    'SELECT share_access_level FROM calendarinstances WHERE id = ?'
                );
                $stmt->execute([$instanceId]);
                $level = $stmt->fetchColumn();

                return $level ?: null;
            } catch (\Exception $e) {
                error_log("[ShareAccessPlugin] propFind error: " . $e->getMessage());
            }
            return null;
        });
    }

    /**
     * On the owner's calendar, expose a map of sharee → access level.
     * Only includes sharees that have a non-null share_access_level.
     *
     * Returns a simple XML string that tsdav can parse.
     */
    public function propFindShareAccessMap(PropFind $propFind, INode $node)
    {
        if (!$node instanceof ICalendar) {
            return;
        }

        $propFind->handle(self::SHARE_ACCESS_MAP_PROP, function () use ($node) {
            try {
                $reflection = new \ReflectionObject($node);
                if (!$reflection->hasProperty('calendarInfo')) {
                    return null;
                }
                $prop = $reflection->getProperty('calendarInfo');
                $info = $prop->getValue($node);

                $calendarId = is_array($info['id']) ? $info['id'][0] : ($info['id'] ?? null);
                if (!$calendarId) {
                    return null;
                }

                $stmt = $this->pdo->prepare(
                    'SELECT share_href, share_access_level FROM calendarinstances '
                    . 'WHERE calendarid = ? AND share_access_level IS NOT NULL'
                );
                $stmt->execute([$calendarId]);
                $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);

                if (empty($rows)) {
                    return null;
                }

                // Build the inner XML as proper child elements via
                // XmlFragment. Returning a plain string would let
                // SabreDAV serialize it as escaped text content (e.g.
                // "&lt;LS:sharee.../&gt;"), which the frontend cannot
                // parse as a structured object. XmlFragment re-parses
                // the inner XML and writes real child elements with the
                // right namespace declarations.
                $xml = '';
                foreach ($rows as $row) {
                    // ENT_QUOTES is required: these values land inside
                    // double-quoted XML attributes and ENT_XML1 alone does
                    // not escape quotes.
                    $href = htmlspecialchars($row['share_href'], ENT_XML1 | ENT_QUOTES);
                    $level = htmlspecialchars($row['share_access_level'], ENT_XML1 | ENT_QUOTES);
                    $xml .= '<LS:sharee xmlns:LS="' . self::LS_NS . '"'
                        . ' href="' . $href . '"'
                        . ' access="' . $level . '"/>';
                }
                return new XmlFragment($xml);
            } catch (\Exception $e) {
                error_log("[ShareAccessPlugin] propFindMap error: " . $e->getMessage());
            }
            return null;
        });
    }

    /**
     * Expose the calendar owner's principal type (e.g., "MAILBOX").
     *
     * The value is injected into calendarInfo by CustomCalendarHome during
     * calendar loading — zero extra DB queries here.
     */
    public function propFindOwnerType(PropFind $propFind, INode $node)
    {
        if (!$node instanceof ICalendar) {
            return;
        }

        $propFind->handle(self::OWNER_TYPE_PROP, function () use ($node) {
            try {
                $reflection = new \ReflectionObject($node);
                if (!$reflection->hasProperty('calendarInfo')) {
                    return null;
                }
                $prop = $reflection->getProperty('calendarInfo');
                $info = $prop->getValue($node);
                return $info[self::OWNER_TYPE_PROP] ?? null;
            } catch (\Exception $e) {
                return null;
            }
        });
    }

    /**
     * Expose "true" for a sync-managed calendar instance. For other
     * instances, the property is not available.
     */
    public function propFindSyncManaged(PropFind $propFind, INode $node)
    {
        if (!$node instanceof ICalendar) {
            return;
        }

        $propFind->handle(self::SYNC_MANAGED_PROP, function () use ($node) {
            try {
                $reflection = new \ReflectionObject($node);
                if (!$reflection->hasProperty('calendarInfo')) {
                    return null;
                }
                $prop = $reflection->getProperty('calendarInfo');
                $info = $prop->getValue($node);

                $instanceId = is_array($info['id']) ? ($info['id'][1] ?? null) : null;
                if (!$instanceId) {
                    return null;
                }

                $stmt = $this->pdo->prepare(
                    'SELECT 1 FROM calendarinstances '
                    . 'WHERE id = ? AND is_sync_managed = TRUE'
                );
                $stmt->execute([$instanceId]);

                return $stmt->fetchColumn() ? 'true' : null;
            } catch (\Exception $e) {
                error_log("[ShareAccessPlugin] propFindSyncManaged error: " . $e->getMessage());
            }
            return null;
        });
    }
}
