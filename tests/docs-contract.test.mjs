import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readDoc(relativePath) {
  return readFileSync(resolve(ROOT, relativePath), "utf8");
}

function markdownTargets(markdown) {
  return [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]);
}

function executableBlocks(markdown) {
  return [...markdown.matchAll(/```(bash|json)\n([\s\S]*?)```/g)].map((match) => ({
    language: match[1],
    body: match[2],
  }));
}

test("bilingual READMEs stay aligned on structure, links, and executable examples", () => {
  const requiredSections = [
    "positioning",
    "value",
    "architecture",
    "requirements",
    "quickstart",
    "configuration",
    "operations",
    "development",
    "license",
  ];
  const requiredTargets = [
    "./README.md",
    "./README.zh-CN.md",
    "./CHANGELOG.md",
    "./OVERVIEW.md",
    "./LICENSE",
    "./docs/images/paseo-grok-build-composer.png",
  ];

  const readmes = [
    ["README.md", readDoc("README.md")],
    ["README.zh-CN.md", readDoc("README.zh-CN.md")],
  ];

  const failures = [];

  for (const [label, contents] of readmes) {
    const links = markdownTargets(contents);
    for (const target of requiredTargets) {
      if (!links.includes(target)) {
        failures.push(`${label} does not link required target ${target}`);
      }
    }

    const sectionOrder = [...contents.matchAll(/<!-- readme:([^ ]+) -->/g)].map(
      (match) => match[1],
    );
    if (JSON.stringify(sectionOrder) !== JSON.stringify(requiredSections)) {
      failures.push(
        `${label} section order (${sectionOrder.join(",")}) differs from bilingual contract (${requiredSections.join(",")})`,
      );
    }

    if (
      !/\[English\]\(\.\/README\.md\) \| \[中文\]\(\.\/README\.zh-CN\.md\) \| \[Changelog\]\(\.\/CHANGELOG\.md\)/.test(
        contents,
      )
    ) {
      failures.push(`${label} does not expose the bilingual/Changelog navigation bar`);
    }
  }

  const english = readmes[0][1];
  const chinese = readmes[1][1];
  if (JSON.stringify(markdownTargets(english)) !== JSON.stringify(markdownTargets(chinese))) {
    failures.push("English and Chinese README link targets differ");
  }
  if (JSON.stringify(executableBlocks(english)) !== JSON.stringify(executableBlocks(chinese))) {
    failures.push("English and Chinese README executable code blocks differ");
  }

  const changelog = readDoc("CHANGELOG.md");
  for (const version of ["0.2.2", "0.2.1", "0.2.0", "0.1.0"]) {
    if (!changelog.includes(`## ${version}`)) {
      failures.push(`CHANGELOG.md does not record release ${version}`);
    }
  }

  assert.deepEqual(failures, []);
});
