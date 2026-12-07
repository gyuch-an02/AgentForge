import { test } from "node:test";
import assert from "node:assert/strict";
import { readFrontmatterScalar } from "./github-skills.js";

test("readFrontmatterScalar reads YAML block scalars, not their indicator", () => {
  assert.equal(readFrontmatterScalar("name: x\ndescription: |\n  Does a thing.\n  Second line.\nother: y\n", "description"), "Does a thing. Second line.");
  assert.equal(readFrontmatterScalar("description: >-\n  Folded text\n", "description"), "Folded text");
  assert.equal(readFrontmatterScalar("description: plain one", "description"), "plain one");
  assert.equal(readFrontmatterScalar('description: "quoted"', "description"), "quoted");
  assert.equal(readFrontmatterScalar("description: |\nname: x\n", "description"), null);
});
