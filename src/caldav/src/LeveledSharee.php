<?php
/**
 * LeveledSharee - a CS:share sharee with its share access level.
 *
 * Only ShareRequest creates it. The level is the LS:share-access text of
 * the request, or null. AuditCalDAVBackend decides which level it stores.
 * A sharee from another request format has no level, even if a client
 * puts LS:share-access in its properties.
 */

namespace Calendars\SabreDav;

use Sabre\DAV\Xml\Element\Sharee;

class LeveledSharee extends Sharee
{
    /** @var string|null */
    public $shareLevel = null;
}
