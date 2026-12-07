import { describe, expect, it } from "vite-plus/test";

import { buildPairingAppLink, readPairingAppLink, resolveRemotePairingTarget } from "./remote.ts";

describe("remote", () => {
  it("derives backend urls and token from a pairing url", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair#token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("accepts pairing urls that still use a query token", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair?token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("derives backend urls from hosted app pairing links", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl:
          "https://app.t3.codes/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%3A44342%2F#token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://desktop.tailnet.ts.net:44342/",
      wsBaseUrl: "wss://desktop.tailnet.ts.net:44342/",
    });
  });

  it("derives backend urls from a host and pairing code", () => {
    expect(
      resolveRemotePairingTarget({
        host: "https://remote.example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("preserves host ports when normalizing a bare host input", () => {
    expect(
      resolveRemotePairingTarget({
        host: "myserver.com:3000",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://myserver.com:3000/",
      wsBaseUrl: "wss://myserver.com:3000/",
    });
  });

  // T3o: a board worker proxy's base path (T3O-84).
  it.each([
    [{ pairingUrl: "https://board.example/api/t3o/workers/w1/pair#token=pairing-token" }],
    [{ pairingUrl: "https://board.example/api/t3o/workers/w1/#token=pairing-token" }],
    [{ host: "https://board.example/api/t3o/workers/w1", pairingCode: "pairing-token" }],
    [
      {
        pairingUrl:
          "https://app.t3.codes/pair?host=https%3A%2F%2Fboard.example%2Fapi%2Ft3o%2Fworkers%2Fw1%2F#token=pairing-token",
      },
    ],
  ])("keeps a proxied environment's base path from %j", (input) => {
    expect(resolveRemotePairingTarget(input)).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://board.example/api/t3o/workers/w1/",
      wsBaseUrl: "wss://board.example/api/t3o/workers/w1/",
    });
  });

  // T3o: a board worker proxy's base path (T3O-84).
  it.each([
    [{ host: "https://myhost.ts.net/settings/connections", pairingCode: "pairing-token" }],
    [{ pairingUrl: "https://myhost.ts.net/settings/pair#token=pairing-token" }],
    [{ host: "https://myhost.ts.net/api/t3o/workers/", pairingCode: "pairing-token" }],
  ])("resets any other path to the root from %j", (input) => {
    expect(resolveRemotePairingTarget(input)).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://myhost.ts.net/",
      wsBaseUrl: "wss://myhost.ts.net/",
    });
  });

  it("round-trips pairing urls through app links on every channel scheme", () => {
    const pairingUrl = "https://vps.example.com/pair#token=ABC123";
    const appLink = buildPairingAppLink(pairingUrl);
    expect(appLink.startsWith("t3code://pair?")).toBe(true);
    expect(readPairingAppLink(appLink)).toBe(pairingUrl);
    expect(readPairingAppLink(appLink.replace("t3code:", "t3code-dev:"))).toBe(pairingUrl);
    expect(readPairingAppLink("t3code://pair")).toBeNull();
    expect(readPairingAppLink(appLink.replace("//pair?", "//pair/other?"))).toBeNull();
    expect(
      readPairingAppLink(`t3code://threads?pairingUrl=${encodeURIComponent(pairingUrl)}`),
    ).toBeNull();
    expect(
      readPairingAppLink(`https://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`),
    ).toBeNull();
  });
});
