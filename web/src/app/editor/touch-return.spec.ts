import { TestBed } from "@angular/core/testing";

import {
  DEFAULT_TOUCH_RETURN,
  TOUCH_RETURN_STORAGE_KEY,
} from "@/lib/keyboard/touch-return";

import { clearBody } from "../testing/dom";
import { TouchReturnSetting } from "./touch-return";

describe("TouchReturnSetting", () => {
  beforeEach(() => window.localStorage.clear());

  afterEach(() => clearBody());

  /** The page's one setting, with its first write-back done. */
  function setting(): TouchReturnSetting {
    const service = TestBed.inject(TouchReturnSetting);
    TestBed.tick();
    return service;
  }

  it("starts at the default, a new line, under the key React uses", () => {
    const service = setting();
    expect(service.touchReturn()).toBe("newline");
    expect(DEFAULT_TOUCH_RETURN).toBe("newline");
    expect(TOUCH_RETURN_STORAGE_KEY).toBe("quilltap:composer:touch-return");
    expect(window.localStorage.getItem(TOUCH_RETURN_STORAGE_KEY)).toBe(
      "newline",
    );
  });

  it("starts from what this browser has stored", () => {
    window.localStorage.setItem(TOUCH_RETURN_STORAGE_KEY, "send");
    expect(setting().touchReturn()).toBe("send");
  });

  it("ignores a stored value that is neither word", () => {
    window.localStorage.setItem(TOUCH_RETURN_STORAGE_KEY, "maybe");
    expect(setting().touchReturn()).toBe("newline");
  });

  it("stores a change as the bare word", () => {
    const service = setting();
    service.setTouchReturn("send");
    TestBed.tick();
    expect(service.touchReturn()).toBe("send");
    expect(window.localStorage.getItem(TOUCH_RETURN_STORAGE_KEY)).toBe("send");
  });

  it("is one value for the whole page", () => {
    const first = setting();
    first.setTouchReturn("send");
    expect(TestBed.inject(TouchReturnSetting).touchReturn()).toBe("send");
  });

  it("follows a change made in another tab", () => {
    const service = setting();
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: TOUCH_RETURN_STORAGE_KEY,
        newValue: "send",
      }),
    );
    expect(service.touchReturn()).toBe("send");
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: TOUCH_RETURN_STORAGE_KEY,
        newValue: "sideways",
      }),
    );
    expect(service.touchReturn()).toBe("send");
  });
});
