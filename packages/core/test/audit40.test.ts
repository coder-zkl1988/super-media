import assert from "node:assert/strict";
import { test } from "node:test";
import { spentOnDay } from "../src/index";

test("今天花了：按这台电脑的日期算，只算成功的，导入的不算", () => {
  const now = new Date(2026, 11, 10, 18, 0, 0);
  const at = (d: number, h: number) => new Date(2026, 11, d, h, 30, 0).toISOString();
  const tasks = [
    { status: "succeeded", cost: 0.6, finishedAt: at(10, 0) },
    { status: "succeeded", cost: 0.45, finishedAt: at(10, 17) },
    { status: "succeeded", cost: 9, finishedAt: at(9, 23) },
    { status: "failed", cost: 5, finishedAt: at(10, 12) },
    { status: "succeeded", cost: null, finishedAt: at(10, 12) },
    { status: "succeeded", cost: 3, finishedAt: at(10, 12), imported: true },
    { status: "running", cost: null },
  ];
  assert.equal(spentOnDay(tasks, now), 1.05);
  assert.equal(spentOnDay([], now), 0);
});
