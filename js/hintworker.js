// The worker the Hint button computes in: one task in, one result (or error) out. See js/hintwork.js and js/hintrunner.js.
import { runHintTask } from './hintwork.js';

self.onmessage = ({ data: { id, task } }) => {
  try { self.postMessage({ id, result: runHintTask(task) }); }
  catch (err) { self.postMessage({ id, error: String(err?.stack || err) }); }
};
