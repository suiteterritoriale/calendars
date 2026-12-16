/**
 * CalDavService share permission detection.
 *
 * The client reads ``{DAV:}current-user-privilege-set`` to know if the
 * user can share a calendar. It reads the owner email from the
 * ``CS:invite`` organizer.
 */
import type { Mock } from "vitest";
import { CalDavService } from "../CalDavService";

function mockResponse(status: number, body = ""): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/xml" }),
    text: async () => body,
  } as unknown as Response;
}

const privilegeSet = (names: string[]) =>
  names.map((name) => `<d:privilege><d:${name}/></d:privilege>`).join("");

const calendarResponse = (uri: string, privileges: string[]) => `
  <d:response>
    <d:href>/caldav/calendars/users/me@example.com/${uri}/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>${uri}</d:displayname>
        <d:resourcetype><d:collection/><cal:calendar/><cs:shared/></d:resourcetype>
        <d:current-user-privilege-set>${privilegeSet(privileges)}</d:current-user-privilege-set>
        <cs:invite>
          <cs:organizer><d:href>/caldav/principals/users/owner%40example.com/</d:href></cs:organizer>
        </cs:invite>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>`;

const MULTISTATUS = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav"
  xmlns:cs="http://calendarserver.org/ns/">
  ${calendarResponse("admin", ["read", "write", "share"])}
  ${calendarResponse("editor", ["read", "write"])}
  ${calendarResponse("single", ["share"])}
</d:multistatus>`;

describe("CalDavService share permission detection", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: Mock;
  let service: CalDavService;

  beforeEach(async () => {
    fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    service = new CalDavService();
    await service.connect({ serverUrl: "http://srv/caldav/", userEmail: "me@example.com" });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("asks for the privilege set and finds the share privilege", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(207, MULTISTATUS));

    const result = await service.fetchCalendars();

    const body = String((fetchMock.mock.calls[0][1] as RequestInit).body);
    expect(body).toMatch(/<\w+:current-user-privilege-set\s*\/>/);
    expect(result.success).toBe(true);
    const canShare = Object.fromEntries(
      (result.data ?? []).map((cal) => [cal.displayName, cal.canShare]),
    );
    expect(canShare).toEqual({ admin: true, editor: false, single: true });
  });

  it("reads the owner email from the invite organizer", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(207, MULTISTATUS));

    const result = await service.fetchCalendars();

    expect(result.data?.[0].ownerEmail).toBe("owner@example.com");
    expect(result.data?.[0].mailboxEmail).toBeUndefined();
  });
});
