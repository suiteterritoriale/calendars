import { generateVisioRoomId, normalizeVisioUrl } from "../visio";

describe("normalizeVisioUrl", () => {
  it("keeps an https link", () => {
    expect(normalizeVisioUrl("https://zoom.us/j/123?pwd=abc")).toBe(
      "https://zoom.us/j/123?pwd=abc",
    );
  });

  it("keeps an http link", () => {
    expect(normalizeVisioUrl("http://meet.example.org/room")).toBe("http://meet.example.org/room");
  });

  it("trims spaces", () => {
    expect(normalizeVisioUrl("  https://visio.example.fr/abc  ")).toBe(
      "https://visio.example.fr/abc",
    );
  });

  it("adds https to a link without a scheme", () => {
    expect(normalizeVisioUrl("meet.google.com/abc-defg-hij")).toBe(
      "https://meet.google.com/abc-defg-hij",
    );
  });

  it("adds https to a host with a port", () => {
    expect(normalizeVisioUrl("meet.example.org:8443/room")).toBe(
      "https://meet.example.org:8443/room",
    );
  });

  it("takes the first link of a pasted invitation", () => {
    const text = "Join the meeting:\nhttps://teams.microsoft.com/l/meetup-join/19%3a.\nID: 123";
    expect(normalizeVisioUrl(text)).toBe("https://teams.microsoft.com/l/meetup-join/19%3a");
  });

  it("strips a closing parenthesis after a pasted link", () => {
    expect(normalizeVisioUrl("Visio (https://zoom.us/j/1)")).toBe("https://zoom.us/j/1");
  });

  it("does not pick a nested link in a single token", () => {
    expect(normalizeVisioUrl("https://a.example.com/r?next=https://b.example.com")).toBe(
      "https://a.example.com/r?next=https://b.example.com",
    );
  });

  it.each([
    [""],
    ["   "],
    ["javascript:alert(1)"],
    ["javascript://%0aalert(1)"],
    ["data:text/html,<script>alert(1)</script>"],
    ["mailto:someone@example.com"],
    ["tel:+33123456789"],
    ["ftp://files.example.com/x"],
    ["file:///etc/passwd"],
    ["localhost:8080"],
    ["notalink"],
    ["some text without a link"],
    ["https://visio.example.fr@evil.example.com/abc"],
    ["https://user:pass@meet.example.org/room"],
  ])("rejects %j", (input) => {
    expect(normalizeVisioUrl(input)).toBeNull();
  });
});

describe("generateVisioRoomId", () => {
  it("returns a string matching the xxx-xxxx-xxx format", () => {
    const id = generateVisioRoomId();
    expect(id).toMatch(/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/);
  });

  it("generates different IDs on subsequent calls", () => {
    const ids = new Set(Array.from({ length: 20 }, () => generateVisioRoomId()));
    expect(ids.size).toBeGreaterThan(1);
  });

  it("has exactly 12 characters (3 + 1 + 4 + 1 + 3)", () => {
    const id = generateVisioRoomId();
    expect(id.length).toBe(12);
  });
});
