#!/usr/bin/env node
import { tryDaemonFastPath } from './dist/daemon-client.mjs'

if (!(await tryDaemonFastPath()))
  await import('./dist/cli.mjs')
