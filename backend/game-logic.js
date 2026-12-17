export const MAX_TEAMS = 6;

export function canonicalWord(value) {
  return String(value).normalize('NFKC').trim().toLowerCase();
}

export function nextDescriber(team, previousId, players) {
  const { players: teamPlayers } = team;
  if (teamPlayers.length < 2) return null;

  const previousIndex = teamPlayers.indexOf(previousId);
  for (let offset = 1; offset <= teamPlayers.length; offset += 1) {
    const playerId = teamPlayers[(previousIndex + offset + teamPlayers.length) % teamPlayers.length];
    if (players.get(playerId)?.connected !== false) return playerId;
  }
  return null;
}

export function validateTeamAssignments(room) {
  if (room.teams.length < 2 || room.teams.length > MAX_TEAMS) {
    return 'Choose between two and six teams.';
  }

  const assigned = new Set();
  for (const team of room.teams) {
    if (team.players.length < 2) return 'You need at least two players on every team.';
    for (const playerId of team.players) {
      if (!room.players.has(playerId) || assigned.has(playerId)) {
        return 'Assign every player to exactly one team before starting.';
      }
      assigned.add(playerId);
    }
  }

  if (assigned.size !== room.players.size) {
    return 'Assign every player to exactly one team before starting.';
  }
  if (!room.teams.some(team => team.players.includes(room.hostId))) {
    return 'Assign the host to a team so they can play.';
  }
  return null;
}

export function calculateTurnPoints(words, guesses, solvedWords, awards, matchedGuesses) {
  const solved = new Set([...solvedWords].map(canonicalWord));
  const usedGuesses = new Set();
  let points = 0;

  words.forEach((word, wordIndex) => {
    if (solved.has(canonicalWord(word))) {
      points += 2;
      const exactIndex = guesses.findIndex(guess => canonicalWord(guess) === canonicalWord(word));
      if (exactIndex >= 0) usedGuesses.add(exactIndex);
      return;
    }

    const guessIndex = Number(matchedGuesses?.[wordIndex]);
    if (!Number.isInteger(guessIndex) || guessIndex < 0 || guessIndex >= guesses.length || usedGuesses.has(guessIndex)) return;
    usedGuesses.add(guessIndex);
    const award = Number(awards?.[wordIndex]);
    if (award === 1 || award === 2) points += award;
  });

  return points;
}

export function finishRegularCycle(room, justFinishedTeamId) {
  if (room.teams.at(-1)?.id !== justFinishedTeamId) return false;

  const highScore = Math.max(...Object.values(room.scores));
  if (highScore < room.settings.targetScore) return false;

  const leaders = room.teams.filter(team => room.scores[team.id] === highScore);
  if (leaders.length === 1) {
    room.status = 'finished';
    room.winningTeam = leaders[0].id;
    room.suddenDeath = false;
    return true;
  }

  room.suddenDeath = true;
  room.suddenDeathTeams = leaders.map(team => team.id);
  room.suddenDeathIndex = -1;
  room.currentTeamId = room.suddenDeathTeams[0];
  room.status = 'sudden-death-pending';
  room.round += 1;
  return true;
}

export function advanceSuddenDeath(room) {
  const nextIndex = room.suddenDeathIndex + 1;
  if (nextIndex < 0 || nextIndex >= room.suddenDeathTeams.length) return null;
  room.suddenDeathIndex = nextIndex;
  room.currentTeamId = room.suddenDeathTeams[nextIndex];
  return room.currentTeamId;
}

export function finishSuddenDeathTurn(room) {
  if (room.suddenDeathIndex < room.suddenDeathTeams.length - 1) {
    room.status = 'sudden-death-pending';
    return false;
  }

  const highScore = Math.max(...room.suddenDeathTeams.map(id => room.scores[id] || 0));
  const leaders = room.suddenDeathTeams.filter(id => (room.scores[id] || 0) === highScore);
  room.suddenDeathTeams = leaders;
  if (leaders.length === 1) {
    room.suddenDeath = false;
    room.status = 'finished';
    room.winningTeam = leaders[0];
    return true;
  }

  room.suddenDeathIndex = -1;
  room.status = 'sudden-death-pending';
  room.round += 1;
  return false;
}
