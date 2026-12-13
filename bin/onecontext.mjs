#!/usr/bin/env node
import { main } from '../src/cli/commands.mjs';

const code = await main(process.argv.slice(2));
// `daemon run` never resolves; every other command ends here.
process.exit(code ?? 0);
