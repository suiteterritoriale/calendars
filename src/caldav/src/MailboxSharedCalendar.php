<?php
/**
 * MailboxSharedCalendar - Sharee instance of a MAILBOX-owned calendar.
 *
 * Read-write sharees (Messages senders and admins) can manage the
 * read-only shares via standard CS:share. ReshareableCalendar gives
 * them the {DAV:}share privilege.
 *
 * Security: MailboxPlugin::restrictSharing() allows only read-only
 * shares in a CS:share request on a MAILBOX calendar. It does not check
 * the DAV:share-resource format. Write access must come through the
 * Messages ACL sync (internal API).
 */

namespace Calendars\SabreDav;

use Sabre\DAV\Sharing\Plugin as SPlugin;

class MailboxSharedCalendar extends ReshareableCalendar
{
    /**
     * Returns the email of the mailbox that owns the calendar.
     */
    public function getMailboxEmail(): ?string
    {
        $prefix = 'principals/mailboxes/';
        foreach ($this->getInvites() as $sharee) {
            if ($sharee->access === SPlugin::ACCESS_SHAREDOWNER
                && str_starts_with($sharee->principal, $prefix)) {
                return substr($sharee->principal, strlen($prefix));
            }
        }
        return null;
    }
}
