// Pure round model. Caller must authenticate actors and authorize call membership.
export function startRound({id, participants, subject, deadline}, now) {
  if (typeof id !== 'string' || !id || !Array.isArray(participants) ||
      participants.some(p => typeof p !== 'string' || !p) ||
      new Set(participants).size !== participants.length || participants.length < 2 ||
      !participants.includes(subject) || !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(deadline) || deadline <= now || deadline - now > 120000)
    throw new Error('invalid round');
  return {id, participants:[...participants], subject, deadline, consent:[], votes:[], status:'consent'};
}
export function transition(round, actor, action, now) {
  if (!round.participants.includes(actor)) throw new Error('not a participant');
  if (!Number.isSafeInteger(now)) throw new Error('invalid time');
  if (['cancelled','revealed'].includes(round.status)) return round;
  if (action.type === 'withdraw' || now >= round.deadline)
    return {...round, status:'cancelled', consent:[], votes:[]};
  if (action.type === 'consent' && round.status === 'consent') {
    const consent = [...new Set([...round.consent,actor])];
    return {...round,consent,status:consent.length === round.participants.length ? 'voting':'consent'};
  }
  if (action.type === 'vote' && round.status === 'voting' && actor !== round.subject &&
      ['bluff','truth','skip'].includes(action.choice)) {
    const votes = [...round.votes.filter(v => v.actor !== actor),{actor,choice:action.choice}];
    return {...round,votes,status:votes.length === round.participants.length-1 ? 'revealed':'voting'};
  }
  throw new Error('invalid action');
}
// Only this projection may be shared with participants; never broadcast raw votes.
export function publicRound(round) {
  const {id,subject,deadline,status} = round;
  const view = {id,subject,deadline,status,label:'Friend guesses — game only, not lie detection'};
  if (status !== 'revealed') return view;
  const bluff = round.votes.filter(v => v.choice === 'bluff').length;
  const truth = round.votes.filter(v => v.choice === 'truth').length;
  return {...view,bluff,truth,skipped:round.votes.length-bluff-truth,
    bluffPercent:bluff+truth ? Math.round(100*bluff/(bluff+truth)):null};
}
