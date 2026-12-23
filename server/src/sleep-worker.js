// Makes one built-in sleep sound (sleepSynth.js) into its WAV file, in a
// worker thread so the server keeps answering meanwhile (the waves take a
// few seconds).
import { workerData } from 'node:worker_threads';
import fs from 'node:fs';
import { makeSound, wavOf } from './sleepSynth.js';

const { key, file } = workerData;
fs.writeFileSync(`${file}.tmp`, wavOf(makeSound(key)));
fs.renameSync(`${file}.tmp`, file);
