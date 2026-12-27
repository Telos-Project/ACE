#!/usr/bin/env node
import { main } from "../src/cli.mjs";
main(process.argv.slice(2)).then(code => process.exit(code), e => { console.error("telos-ace: " + e.message); process.exit(1); });
