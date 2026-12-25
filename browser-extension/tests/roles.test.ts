import { describe, expect, it } from "vitest";
import { planText } from "../src/agent/fastpath";
import { type Roles, meet, roleOf, toRemove } from "../src/background/roles";

const fresh = (): Roles => ({ of: {}, adopted: false });

describe("owner and guest phones", () => {
  it("makes the first phone the owner and later ones guests", () => {
    let roles = meet(fresh(), [])!; // a new install: the relay lists nobody yet
    roles = meet(roles, ["mine"])!;
    roles = meet(roles, ["mine", "friend"])!;
    expect([roleOf(roles, "mine"), roleOf(roles, "friend"), roleOf(roles, "stranger")]).toEqual(["owner", "guest", "guest"]);
    expect(meet(roles, ["mine", "friend"])).toBeNull(); // nothing new: nothing to save
  });

  it("keeps phones paired before the update as owners, and earlier guest marks", () => {
    const old: Roles = { of: { g: "guest" }, adopted: false };
    const roles = meet(old, ["a", "b", "g"])!;
    expect(["a", "b", "g"].map((id) => roleOf(roles, id))).toEqual(["owner", "owner", "guest"]);
    expect(roleOf(meet(roles, ["a", "b", "g", "new"])!, "new")).toBe("guest");
  });

  it("removes the guests on a new QR, or everyone but the asker", () => {
    const roles: Roles = { of: { mine: "owner", partner: "owner", f1: "guest", f2: "guest" }, adopted: true };
    expect(toRemove(roles, ["mine", "f1"])).toEqual(["f1", "f2"]); // f2 is offline but still paired
    expect(toRemove(roles, ["mine", "partner", "f1"], "mine")).toEqual(["f1", "f2", "partner"]);
  });

  it("understands \"remove every other phone\"", () => {
    for (const said of ["remove every other phone", "remove all other phones", "kick out the other devices"]) {
      expect(planText(said)?.steps).toEqual([{ op: "qr_control", args: { action: "clear" } }]);
    }
  });
});

describe("the TV page's address the phones see", () => {
  it("drops logins, fragments and the query outside the media sites", async () => {
    const { shareableUrl } = await import("../src/agent/policy");
    expect(shareableUrl("https://www.youtube.com/watch?v=abc#t=1")).toBe("https://www.youtube.com/watch?v=abc");
    expect(shareableUrl("https://bank.example/reset?token=s3cret#x")).toBe("https://bank.example/reset");
    expect(shareableUrl("https://me:pw@site.example/a")).toBe("https://site.example/a");
    expect(shareableUrl("chrome://settings")).toBeNull();
  });
});

it("a phone keeps its name when another like it joins, and the number goes when the phone does", async () => {
  const { nameAll } = await import("../src/background/roles");
  const phone = (device_id: string, name = "iPhone") => ({ device_id, name, online: true, last_seen: 1 });
  const first = nameAll({}, [phone("z")]);
  expect(first.changed).toBe(true);
  const both = nameAll(first.names, [phone("a"), phone("z")]);
  expect(both.list.map((d) => d.name)).toEqual(["iPhone 2", "iPhone"]);
  expect(nameAll(both.names, [phone("z"), phone("a")]).changed).toBe(false);
  const left = nameAll(both.names, [phone("a")]);
  expect(left.list[0]!.name).toBe("iPhone 2");
  expect(nameAll(left.names, [phone("a"), phone("b", "iphone")]).list[1]!.name).toBe("iphone");
});
