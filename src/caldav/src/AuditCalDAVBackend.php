<?php
/**
 * AuditCalDAVBackend - Extends SabreDAV's PDO backend with audit columns.
 *
 * Tracks channel_id, created_by, modified_by, created_at, and modified_by_at
 * on calendarobjects. AuditContextPlugin sets the context once for each
 * request with setCurrentPrincipal() and setCurrentChannelId().
 *
 * Overrides createCalendarObject/updateCalendarObject to include audit
 * columns directly in the INSERT/UPDATE statement (single query).
 *
 * Also overrides updateInvites to protect the owner and to store the
 * share access level of each sharee.
 */

namespace Calendars\SabreDav;

use Sabre\CalDAV\Backend\PDO;
use Sabre\DAV\Exception\Forbidden;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;

class AuditCalDAVBackend extends PDO
{
    /** @var string|null Authenticated principal email */
    private $currentPrincipal = null;

    /** @var string|null Channel UUID (when request comes via channel token) */
    private $currentChannelId = null;

    /**
     * Set the authenticated principal email for the current request.
     */
    public function setCurrentPrincipal(?string $email): void
    {
        $this->currentPrincipal = $email;
    }

    /**
     * Set the channel ID for the current request.
     */
    public function setCurrentChannelId(?string $channelId): void
    {
        $this->currentChannelId = $channelId;
    }

    /** @var callable|null Gives the stored data as the client sees it */
    private $queryView = null;

    /**
     * Make calendarQuery() match its filters against the data as the
     * client sees it. SharedCalendarPrivacyPlugin sets it for a masked share.
     */
    public function setQueryView(?callable $view): void
    {
        $this->queryView = $view;
    }

    protected function validateFilterForObject(array $object, array $filters)
    {
        if ($this->queryView !== null) {
            if (!isset($object['calendardata'])) {
                return false;
            }
            $data = $object['calendardata'];
            if (is_resource($data)) {
                $data = stream_get_contents($data);
            }
            $object['calendardata'] = ($this->queryView)((string) $data);
        }
        return parent::validateFilterForObject($object, $filters);
    }

    /**
     * Update the sharees of a calendar and their share access levels.
     *
     * Refuse a change to the access of the owner principal. SabreDAV
     * finds an existing sharee by its href. The owner has its principal
     * URI as href, so a share with the owner email adds a new instance.
     * A removal of the owner is allowed: the legacy "unshare all"
     * PROPPATCH sends it, and the parent does not remove the owner
     * instance.
     *
     * Copy a new share from the owner instance, not from the instance of
     * the sharee that sends the request. That instance has the personal
     * name and color of the sharee, and the same request can remove it.
     *
     * Accept only the read, read-write and no-access states. The other
     * states give the rights of the owner.
     *
     * Lock the owner instance, so the sharing changes of a calendar run
     * one after the other. Then check again that a sharee who sends the
     * request still has the share right.
     *
     * Write the shares and the levels in one transaction. A level must
     * agree with the access: "freebusy" with read, "admin" with
     * read-write. A CS:share request carries a level for each sharee (see
     * LeveledSharee). Another request carries no level. Then a read
     * access keeps "freebusy", the most restricted level, and a
     * read-write access removes the level.
     *
     * @param \Sabre\DAV\Xml\Element\Sharee[] $sharees
     */
    public function updateInvites($calendarId, array $sharees)
    {
        if (!is_array($calendarId)) {
            parent::updateInvites($calendarId, $sharees);
            return;
        }

        foreach ($sharees as $sharee) {
            if (!in_array($sharee->access, [
                SharingPlugin::ACCESS_READ,
                SharingPlugin::ACCESS_READWRITE,
                SharingPlugin::ACCESS_NOACCESS,
            ], true)) {
                throw new Forbidden('A sharee can only get the read or read-write access.');
            }
        }

        $this->pdo->beginTransaction();
        try {
            $stmt = $this->pdo->prepare(
                'SELECT ci.id, ci.principaluri, p.calendar_user_type'
                . ' FROM ' . $this->calendarInstancesTableName . ' ci'
                . ' LEFT JOIN principals p ON p.uri = ci.principaluri'
                . ' WHERE ci.calendarid = ? AND ci.access = ?'
                . ' FOR UPDATE OF ci'
            );
            $stmt->execute([$calendarId[0], SharingPlugin::ACCESS_SHAREDOWNER]);
            $owner = $stmt->fetch(\PDO::FETCH_ASSOC);
            if ($owner) {
                $this->refuseOwner($owner['principaluri'], $sharees);
                if ((int) $owner['id'] !== (int) $calendarId[1]) {
                    $this->checkShareRight(
                        (int) $calendarId[1],
                        $owner['calendar_user_type'] === PrincipalBackend::TYPE_MAILBOX
                    );
                }
                $calendarId = [$calendarId[0], (int) $owner['id']];
            }
            parent::updateInvites($calendarId, $sharees);
            $this->updateShareLevels($calendarId[0], $sharees);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            $this->pdo->rollBack();
            throw $e;
        }
    }

    /**
     * Refuse the request when the sharee instance lost its share right.
     *
     * The ACL check runs before the transaction, so a concurrent request
     * can remove the right after the check. The owner row is locked, so
     * this check sees the last committed state. A sharee keeps the share
     * right with read-write access and the "admin" level. On a mailbox
     * calendar, read-write access is enough.
     */
    private function checkShareRight(int $instanceId, bool $mailboxOwned): void
    {
        $stmt = $this->pdo->prepare(
            'SELECT access, share_access_level FROM ' . $this->calendarInstancesTableName
            . ' WHERE id = ?'
        );
        $stmt->execute([$instanceId]);
        $instance = $stmt->fetch(\PDO::FETCH_ASSOC);

        $allowed = $instance
            && (int) $instance['access'] === SharingPlugin::ACCESS_READWRITE
            && ($mailboxOwned || $instance['share_access_level'] === 'admin');
        if (!$allowed) {
            throw new Forbidden('You cannot share this calendar.');
        }
    }

    /**
     * @param \Sabre\DAV\Xml\Element\Sharee[] $sharees
     */
    private function refuseOwner(string $ownerPrincipal, array $sharees): void
    {
        foreach ($sharees as $sharee) {
            if ($sharee->access !== SharingPlugin::ACCESS_NOACCESS
                && is_string($sharee->principal)
                && strcasecmp(trim($sharee->principal, '/'), trim($ownerPrincipal, '/')) === 0) {
                throw new Forbidden('The access of the calendar owner cannot change.');
            }
        }
    }

    /**
     * @param \Sabre\DAV\Xml\Element\Sharee[] $sharees
     */
    private function updateShareLevels($calendarId, array $sharees): void
    {
        $table = $this->calendarInstancesTableName;
        $set = $this->pdo->prepare(
            'UPDATE ' . $table . ' SET share_access_level = ?'
            . ' WHERE calendarid = ? AND share_href = ?'
        );
        $removeAdmin = $this->pdo->prepare(
            'UPDATE ' . $table . ' SET share_access_level = NULL'
            . " WHERE calendarid = ? AND share_href = ? AND share_access_level = 'admin'"
        );

        foreach ($sharees as $sharee) {
            if ($sharee->access === SharingPlugin::ACCESS_NOACCESS) {
                continue;
            }
            if ($sharee instanceof LeveledSharee) {
                $set->execute([
                    self::levelForAccess($sharee->shareLevel, $sharee->access),
                    $calendarId,
                    $sharee->href,
                ]);
            } elseif ($sharee->access === SharingPlugin::ACCESS_READ) {
                $removeAdmin->execute([$calendarId, $sharee->href]);
            } else {
                $set->execute([null, $calendarId, $sharee->href]);
            }
        }
    }

    /**
     * Return the level to store for a sharee. Only "freebusy" with read and
     * "admin" with read-write are valid. Any other level gives null, so
     * the column never holds an unknown value.
     */
    private static function levelForAccess(?string $level, int $access): ?string
    {
        if ($level === 'freebusy' && $access === SharingPlugin::ACCESS_READ) {
            return $level;
        }
        if ($level === 'admin' && $access === SharingPlugin::ACCESS_READWRITE) {
            return $level;
        }
        return null;
    }

    /**
     * Creates a new calendar object with audit columns.
     *
     * Reproduces the parent logic with channel_id, created_by, modified_by,
     * created_at, and modified_by_at included in the INSERT.
     *
     * @param mixed $calendarId
     * @param string $objectUri
     * @param string $calendarData
     * @return string|null
     */
    public function createCalendarObject($calendarId, $objectUri, $calendarData)
    {
        if (!is_array($calendarId)) {
            throw new \InvalidArgumentException(
                'The value passed to $calendarId is expected to be an array'
                . ' with a calendarId and an instanceId'
            );
        }
        list($calendarId, $instanceId) = $calendarId;

        $extraData = $this->getDenormalizedData($calendarData);
        $now = time();

        $stmt = $this->pdo->prepare(
            'INSERT INTO ' . $this->calendarObjectTableName
            . ' (calendarid, uri, calendardata, lastmodified, etag, size,'
            . ' componenttype, firstoccurence, lastoccurence, uid,'
            . ' channel_id, created_by, modified_by, created_at, modified_by_at)'
            . ' VALUES'
            . ' (:calendarid, :uri, :calendardata, :lastmodified, :etag, :size,'
            . ' :componenttype, :firstoccurence, :lastoccurence, :uid,'
            . ' :channel_id, :created_by, :modified_by, :created_at, :modified_by_at)'
        );
        $stmt->bindParam('calendarid', $calendarId, \PDO::PARAM_INT);
        $stmt->bindParam('uri', $objectUri, \PDO::PARAM_STR);
        $stmt->bindParam('calendardata', $calendarData, \PDO::PARAM_LOB);
        $stmt->bindParam('lastmodified', $now, \PDO::PARAM_INT);
        $stmt->bindParam('etag', $extraData['etag'], \PDO::PARAM_STR);
        $stmt->bindParam('size', $extraData['size'], \PDO::PARAM_INT);
        $stmt->bindParam('componenttype', $extraData['componentType'], \PDO::PARAM_STR);
        $stmt->bindParam('firstoccurence', $extraData['firstOccurence'], \PDO::PARAM_INT);
        $stmt->bindParam('lastoccurence', $extraData['lastOccurence'], \PDO::PARAM_INT);
        $stmt->bindParam('uid', $extraData['uid'], \PDO::PARAM_STR);
        $stmt->bindParam('channel_id', $this->currentChannelId, \PDO::PARAM_STR);
        $stmt->bindParam('created_by', $this->currentPrincipal, \PDO::PARAM_STR);
        $stmt->bindParam('modified_by', $this->currentPrincipal, \PDO::PARAM_STR);
        $stmt->bindParam('created_at', $now, \PDO::PARAM_INT);
        $stmt->bindParam('modified_by_at', $now, \PDO::PARAM_INT);
        $stmt->execute();

        $this->addChange($calendarId, $objectUri, 1);

        return '"' . $extraData['etag'] . '"';
    }

    /**
     * Updates an existing calendar object with audit columns.
     *
     * Reproduces the parent logic with modified_by, modified_by_at, and
     * channel_id (via COALESCE to preserve original) in the UPDATE.
     *
     * @param mixed $calendarId
     * @param string $objectUri
     * @param string $calendarData
     * @return string|null
     */
    public function updateCalendarObject($calendarId, $objectUri, $calendarData)
    {
        if (!is_array($calendarId)) {
            throw new \InvalidArgumentException(
                'The value passed to $calendarId is expected to be an array'
                . ' with a calendarId and an instanceId'
            );
        }
        list($calendarId, $instanceId) = $calendarId;

        $extraData = $this->getDenormalizedData($calendarData);
        $now = time();

        $stmt = $this->pdo->prepare(
            'UPDATE ' . $this->calendarObjectTableName . ' SET'
            . ' calendardata = :calendardata, lastmodified = :lastmodified,'
            . ' etag = :etag, size = :size, componenttype = :componenttype,'
            . ' firstoccurence = :firstoccurence, lastoccurence = :lastoccurence,'
            . ' uid = :uid,'
            . ' modified_by = :modified_by, modified_by_at = :modified_by_at,'
            . ' channel_id = COALESCE(:channel_id, channel_id)'
            . ' WHERE calendarid = :calendarid AND uri = :uri'
        );
        $stmt->bindParam('calendardata', $calendarData, \PDO::PARAM_LOB);
        $stmt->bindParam('lastmodified', $now, \PDO::PARAM_INT);
        $stmt->bindParam('etag', $extraData['etag'], \PDO::PARAM_STR);
        $stmt->bindParam('size', $extraData['size'], \PDO::PARAM_INT);
        $stmt->bindParam('componenttype', $extraData['componentType'], \PDO::PARAM_STR);
        $stmt->bindParam('firstoccurence', $extraData['firstOccurence'], \PDO::PARAM_INT);
        $stmt->bindParam('lastoccurence', $extraData['lastOccurence'], \PDO::PARAM_INT);
        $stmt->bindParam('uid', $extraData['uid'], \PDO::PARAM_STR);
        $stmt->bindParam('modified_by', $this->currentPrincipal, \PDO::PARAM_STR);
        $stmt->bindParam('modified_by_at', $now, \PDO::PARAM_INT);
        $stmt->bindParam('channel_id', $this->currentChannelId, \PDO::PARAM_STR);
        $stmt->bindParam('calendarid', $calendarId, \PDO::PARAM_INT);
        $stmt->bindParam('uri', $objectUri, \PDO::PARAM_STR);
        $stmt->execute();

        $this->addChange($calendarId, $objectUri, 2);

        return '"' . $extraData['etag'] . '"';
    }

    /**
     * The ``calendarobjects.calendardata`` column is a PostgreSQL ``bytea``
     * (LOB), so PDO returns it as a stream resource on read. SabreDAV and
     * vobject's ITip\\Broker do ``is_string()`` checks downstream and
     * silently treat non-strings as "no data" — the most visible symptom is
     * that deleting an event with attendees produces zero CANCEL iTIP
     * messages because ``parseEvent`` bails when ``$node->get()`` is a
     * stream. We materialise the stream once at the backend boundary so
     * every caller (CalendarObject::get, REPORT calendar-multiget, the
     * scheduling plugin, the internal API, etc.) sees a string.
     */
    private static function materializeCalendarData(?array $row): ?array
    {
        if ($row === null) {
            return $row;
        }
        if (isset($row['calendardata']) && is_resource($row['calendardata'])) {
            $contents = stream_get_contents($row['calendardata']);
            // stream_get_contents() returns false on read failure; coerce to
            // null so downstream `is_string()` checks treat the row as
            // "no data" instead of `false` (a bool would otherwise sneak
            // through and corrupt iTIP/REPORT serialization).
            $row['calendardata'] = $contents === false ? null : $contents;
        }
        return $row;
    }

    public function getCalendarObject($calendarId, $objectUri)
    {
        return self::materializeCalendarData(parent::getCalendarObject($calendarId, $objectUri));
    }

    public function getMultipleCalendarObjects($calendarId, array $uris)
    {
        return array_map(
            [self::class, 'materializeCalendarData'],
            parent::getMultipleCalendarObjects($calendarId, $uris)
        );
    }
}
