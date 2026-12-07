import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads both sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    expect(fetch).toHaveBeenCalledTimes(2);
    unlockNotificationAudio();
    await playNotificationSound("completion", () => true);
    await playNotificationSound("input", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(audio.started).toBe(2);
  });
});

// T3o: the board's card alerts and upstream's thread alerts add up to one badge.
describe("setBoardNotificationBadge", () => {
  it("draws the sum of thread and card alerts", async () => {
    const setNotificationBadge = vi.fn(
      async (_badge: { count: number; image: string | null }) => {},
    );
    vi.stubGlobal("window", {
      desktopBridge: { getClientPlatform: () => "darwin", setNotificationBadge },
    });
    const notifications = await import("./threadNotifications");
    notifications.setNotificationBadge(2);
    notifications.setBoardNotificationBadge(3);
    notifications.setNotificationBadge(0);
    expect(setNotificationBadge.mock.calls.map(([badge]) => badge)).toEqual([
      { count: 2, image: null },
      { count: 5, image: null },
      { count: 3, image: null },
    ]);
  });
});
