// The defaults of action.yml as the runner hands them over, so that tests run with what ships. Expressions such
// as ${{ github.token }} are the runner's to fill in and come out empty.

import { readFileSync } from "node:fs";

export function defaultInputs() {
  const yaml = readFileSync(new URL("../action.yml", import.meta.url), "utf8");
  const inputs = yaml.slice(yaml.indexOf("\ninputs:"), yaml.indexOf("\noutputs:"));
  const env = {};
  let name;
  for (const line of inputs.split("\n")) {
    name = line.match(/^ {2}([\w-]+):$/)?.[1] ?? name;
    const value = line.match(/^ {4}default: (.*)$/)?.[1];
    if (value !== undefined) {
      env[`INPUT_${name.toUpperCase()}`] = value.includes("${{") ? "" : value.replace(/^"(.*)"$/, "$1");
    }
  }
  return env;
}
