// Unit tests for external-protocol opening
// (client/src/externalLinks.ts): inside the desktop sandboxed
// iframe a plain mailto navigation is dropped, so desktop clicks
// go through window.open(_blank) with a location fallback;
// mobile clicks are never intercepted. Dialing/texting are
// plain native tel:/sms: links, never intercepted: telprompt:
// and the intercept-and-retry fallback were both dropped by
// the app container (2026-12-26 iPhone tests「簡訊可以，但
// 撥打不行」), so clicks are only logged for diagnosis.
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  handleMailtoClick,
  httpsHref,
  logNativeProtocolClick,
  mailtoHref,
  openMailto,
  protocolScheme,
  PROTOCOL_WATCH_MS,
  webHref,
} from "../client/src/externalLinks";

const HREF = "mailto:name@example.com?subject=hi";

function clickEvent(overrides: Partial<{
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}> = {}) {
  return {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
    ...overrides,
  };
}

describe("openMailto", () => {
  test("popup success opens the href and clears opener, no navigation", () => {
    const popup: { opener: unknown } = { opener: {} };
    let opened = "";
    let navigated = "";
    const route = openMailto(HREF, {
      openWindow: (url) => {
        opened = url;
        return popup;
      },
      navigate: (url) => {
        navigated = url;
      },
    });
    expect(route).toBe("popup");
    expect(opened).toBe(HREF);
    expect(popup.opener).toBeNull();
    expect(navigated).toBe("");
  });

  test("blocked popup (null) falls back to plain navigation", () => {
    let navigated = "";
    const route = openMailto(HREF, {
      openWindow: () => null,
      navigate: (url) => {
        navigated = url;
      },
    });
    expect(route).toBe("navigate");
    expect(navigated).toBe(HREF);
  });

  test("throwing openWindow falls back to plain navigation", () => {
    let navigated = "";
    const route = openMailto(HREF, {
      openWindow: () => {
        throw new Error("blocked");
      },
      navigate: (url) => {
        navigated = url;
      },
    });
    expect(route).toBe("navigate");
    expect(navigated).toBe(HREF);
  });
});

describe("handleMailtoClick", () => {
  test("desktop plain left click is intercepted and opens via popup", () => {
    const event = clickEvent();
    let opened = "";
    const handled = handleMailtoClick(event, HREF, true, {
      openWindow: (url) => {
        opened = url;
        return { opener: null };
      },
      navigate: () => undefined,
    });
    expect(handled).toBe(true);
    expect(event.prevented).toBe(true);
    expect(opened).toBe(HREF);
  });

  test("mobile click is never intercepted", () => {
    const event = clickEvent();
    let opened = false;
    const handled = handleMailtoClick(event, HREF, false, {
      openWindow: () => {
        opened = true;
        return { opener: null };
      },
      navigate: () => undefined,
    });
    expect(handled).toBe(false);
    expect(event.prevented).toBe(false);
    expect(opened).toBe(false);
  });

  test("modified and middle clicks stay with the browser", () => {
    for (const overrides of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      const event = clickEvent(overrides);
      const handled = handleMailtoClick(event, HREF, true, {
        openWindow: () => ({ opener: null }),
        navigate: () => undefined,
      });
      expect(handled).toBe(false);
      expect(event.prevented).toBe(false);
    }
  });
});

const TEL_HREF = "tel:+886223800000,,112";
const SMS_HREF = "sms:+886912345678";

// Manual log + interrupt/timer plumbing for logNativeProtocolClick.
function protocolDeps() {
  const state = {
    logs: [] as string[],
    timerMs: -1,
    fireTimer: () => undefined as void,
    timerCancelled: false,
    interrupt: (_kind: string) => undefined as void,
    listening: false,
    clock: 1000,
  };
  const deps = {
    log: (ev: string, detail: string) => {
      state.logs.push(`${ev} ${detail}`);
    },
    onInterrupt: (cb: (kind: string) => void) => {
      state.interrupt = cb;
      state.listening = true;
      return () => {
        state.listening = false;
      };
    },
    schedule: (fn: () => void, ms: number) => {
      state.timerMs = ms;
      state.fireTimer = fn;
      return () => {
        state.timerCancelled = true;
      };
    },
    now: () => state.clock,
  };
  return { state, deps };
}

describe("protocolScheme", () => {
  test("extracts allowlisted schemes only, never the number", () => {
    expect(protocolScheme(TEL_HREF)).toBe("tel");
    expect(protocolScheme(SMS_HREF)).toBe("sms");
    expect(protocolScheme("https://example.invalid/contact.vcf?sig=x")).toBe("?");
    expect(protocolScheme("blob:https://example.invalid/abc-123")).toBe("?");
    expect(protocolScheme("telprompt:+886912345678")).toBe("?");
    expect(protocolScheme("javascript:alert(1)")).toBe("?");
  });
});

describe("logNativeProtocolClick", () => {
  test("logs handler entry + scheme + native path, returns unintercepted", () => {
    const { state, deps } = protocolDeps();
    const handled = logNativeProtocolClick(TEL_HREF, "picker", deps);
    expect(handled).toBe(false);
    expect(state.logs).toEqual([
      "protocol-click src=picker scheme=tel native=1 open=skipped fallback=none ext=1",
    ]);
    // The number itself never reaches the log.
    expect(state.logs.join(" ")).not.toContain("223800000");
    expect(state.timerMs).toBe(PROTOCOL_WATCH_MS);
    expect(state.listening).toBe(true);
  });

  test("sms click logs scheme=sms ext=0 (working control group)", () => {
    const { state, deps } = protocolDeps();
    logNativeProtocolClick(SMS_HREF, "picker", deps);
    expect(state.logs[0]).toBe(
      "protocol-click src=picker scheme=sms native=1 open=skipped fallback=none ext=0",
    );
    expect(state.logs.join(" ")).not.toContain("912345678");
  });

  test("blur/hidden/focus after the click are logged once each with dt", () => {
    const { state, deps } = protocolDeps();
    logNativeProtocolClick(TEL_HREF, "detail", deps);
    state.clock = 1450;
    state.interrupt("blur");
    state.interrupt("blur");
    state.clock = 2000;
    state.interrupt("hidden");
    expect(state.logs.slice(1)).toEqual([
      "protocol-interrupt src=detail scheme=tel kind=blur dt=450ms",
      "protocol-interrupt src=detail scheme=tel kind=hidden dt=1000ms",
    ]);
  });

  test("watch end summarizes seen interrupts and stops listening", () => {
    const { state, deps } = protocolDeps();
    logNativeProtocolClick(TEL_HREF, "list", deps);
    state.interrupt("pagehide");
    state.fireTimer();
    expect(state.logs[state.logs.length - 1]).toBe(
      "protocol-watch-end src=list scheme=tel seen=pagehide",
    );
    expect(state.listening).toBe(false);
  });

  test("watch end with no interrupt reads seen=none (dropped click)", () => {
    const { state, deps } = protocolDeps();
    logNativeProtocolClick(TEL_HREF, "list", deps);
    state.fireTimer();
    expect(state.logs[state.logs.length - 1]).toBe(
      "protocol-watch-end src=list scheme=tel seen=none",
    );
  });

  test("a new click replaces the previous watch", () => {
    const first = protocolDeps();
    logNativeProtocolClick(TEL_HREF, "list", first.deps);
    const second = protocolDeps();
    logNativeProtocolClick(SMS_HREF, "picker", second.deps);
    expect(first.state.listening).toBe(false);
    expect(first.state.timerCancelled).toBe(true);
    expect(second.state.listening).toBe(true);
    second.state.fireTimer();
  });
});


describe("href assembly safety", () => {
  test("mailtoHref accepts a plain address and encodes subject/body", () => {
    expect(mailtoHref("ming@example.com")).toBe("mailto:ming@example.com");
    expect(mailtoHref("ming+tag@example.com.tw", "主旨 a&b", "內文?x")).toBe(
      `mailto:ming+tag@example.com.tw?subject=${encodeURIComponent("主旨 a&b")}&body=${encodeURIComponent("內文?x")}`,
    );
  });

  test("mailtoHref rejects addresses that would change mailto semantics", () => {
    for (const bad of [
      "ming@example.com?subject=evil",
      "ming@example.com&body=evil",
      "ming example.com",
      "ming@example",
      "ming@.example.com",
      "a@b.com,c@d.com",
      "ming@example.com\nBcc: x@y.com",
      "",
    ]) {
      expect(mailtoHref(bad)).toBe("");
    }
  });

  test("webHref allows http/https and bare hosts only", () => {
    expect(webHref("example.com/path")).toBe("https://example.com/path");
    expect(webHref("https://example.com/a?b=c")).toBe(
      "https://example.com/a?b=c",
    );
    expect(webHref("http://example.com")).toBe("http://example.com/");
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "file:///etc/passwd",
      "https://user:pass@example.com/",
      "exa mple.com",
      "https://example.com/\npath",
      "",
    ]) {
      expect(webHref(bad)).toBe("");
    }
  });

  test("httpsHref requires https for background sources", () => {
    expect(httpsHref("https://example.com/page")).toBe(
      "https://example.com/page",
    );
    expect(httpsHref("http://example.com/page")).toBe("");
    expect(httpsHref("javascript:alert(1)")).toBe("");
  });
});
