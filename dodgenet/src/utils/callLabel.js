import { formatDuration } from './format';

// What a record of a call says, for the person who reads it. `outgoing` is true when this person made the call.
// A call that was connected has its length ("Incoming call · 2:13"); the others say what happened.
export function callLabel(call, outgoing, t) {
  const keys = {
    completed: outgoing
      ? (call.video ? 'calls.log.outgoingVideo' : 'calls.log.outgoing')
      : (call.video ? 'calls.log.incomingVideo' : 'calls.log.incoming'),
    missed: outgoing ? 'calls.ended.no_answer' : 'calls.ended.missed',
    declined: outgoing ? 'calls.ended.declined' : 'calls.log.declinedIn',
    busy: outgoing ? 'calls.ended.busy' : 'calls.ended.missed',          // the one who was busy missed the call
    failed: 'calls.ended.failed',
  };
  const text = t(keys[call.outcome]);
  return call.outcome === 'completed' ? `${text} · ${formatDuration(call.duration)}` : text;
}
