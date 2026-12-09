<?php
/**
 * LeveledSharee - a CS:share sharee with its share access level.
 *
 * Only ShareRequest creates it. The level is "freebusy", "admin" or null.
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
