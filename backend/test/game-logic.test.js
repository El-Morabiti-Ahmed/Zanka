import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceSuddenDeath, calculateTurnPoints, finishRegularCycle,
  finishSuddenDeathTurn, nextDescriber, validateTeamAssignments
} from '../game-logic.js';

function makeRoom(teamSizes) {
  const players = new Map();
  const teams = teamSizes.map((size, teamIndex) => {
    const id = `team-${teamIndex + 1}`;
    const members = Array.from({ length: size }, (_, playerIndex) => {
      const playerId = `${id}-player-${playerIndex + 1}`;
      players.set(playerId, { id: playerId, connected: true, teamId: id });
      return playerId;
    });
    return { id, name: id, players: members };
  });
  return {
    players,
    teams,
    hostId: teams[0].players[0],
    scores: Object.fromEntries(teams.map(team => [team.id, 0])),
    settings: { targetScore: 20 },
    round: 1
  };
}

test('describer rotation advances independently for two teams of two', () => {
  const room = makeRoom([2, 2]);
  const [first, second] = room.teams;
  const previous = new Map();

  assert.equal(nextDescriber(first, previous.get(first.id), room.players), first.players[0]);
  assert.equal(nextDescriber(second, previous.get(second.id), room.players), second.players[0]);
  previous.set(first.id, first.players[0]);
  previous.set(second.id, second.players[0]);
  assert.equal(nextDescriber(first, previous.get(first.id), room.players), first.players[1]);
  assert.equal(nextDescriber(second, previous.get(second.id), room.players), second.players[1]);
  previous.set(first.id, first.players[1]);
  previous.set(second.id, second.players[1]);
  assert.equal(nextDescriber(first, previous.get(first.id), room.players), first.players[0]);
  assert.equal(nextDescriber(second, previous.get(second.id), room.players), second.players[0]);
});

test('four teams rotate through each member once per full team cycle', () => {
  const room = makeRoom([4, 4, 4, 4]);
  const previous = new Map();
  for (let cycle = 0; cycle < 4; cycle += 1) {
    for (const team of room.teams) {
      assert.equal(nextDescriber(team, previous.get(team.id), room.players), team.players[cycle]);
      previous.set(team.id, team.players[cycle]);
    }
  }
});

test('uneven team sizes wrap independently and skip disconnected describers', () => {
  const room = makeRoom([2, 3]);
  const [shortTeam, longTeam] = room.teams;
  const previous = new Map();
  assert.equal(nextDescriber(shortTeam, undefined, room.players), shortTeam.players[0]);
  assert.equal(nextDescriber(longTeam, undefined, room.players), longTeam.players[0]);
  previous.set(shortTeam.id, shortTeam.players[0]);
  previous.set(longTeam.id, longTeam.players[0]);

  room.players.get(longTeam.players[1]).connected = false;
  assert.equal(nextDescriber(shortTeam, previous.get(shortTeam.id), room.players), shortTeam.players[1]);
  assert.equal(nextDescriber(longTeam, previous.get(longTeam.id), room.players), longTeam.players[2]);
  previous.set(longTeam.id, longTeam.players[2]);
  room.players.get(longTeam.players[1]).connected = true;
  assert.equal(nextDescriber(longTeam, previous.get(longTeam.id), room.players), longTeam.players[0]);
});

test('assignment validation supports every team count from two through six', () => {
  for (let count = 2; count <= 6; count += 1) {
    assert.equal(validateTeamAssignments(makeRoom(Array(count).fill(2))), null);
  }
  assert.equal(validateTeamAssignments(makeRoom([3, 2, 4])), null);
});

test('assignment validation rejects undersized, duplicated, and unassigned players', () => {
  const undersized = makeRoom([2, 1]);
  assert.match(validateTeamAssignments(undersized), /at least two players/);

  const duplicated = makeRoom([2, 2]);
  duplicated.teams[1].players[0] = duplicated.teams[0].players[0];
  assert.match(validateTeamAssignments(duplicated), /exactly one team/);

  const unassigned = makeRoom([3, 2]);
  unassigned.teams[0].players.pop();
  assert.match(validateTeamAssignments(unassigned), /exactly one team/);

  const tooManyTeams = makeRoom(Array(7).fill(2));
  assert.match(validateTeamAssignments(tooManyTeams), /two and six/);
});

test('scoring awards exact solutions automatically and manual matches at most once', () => {
  assert.equal(calculateTurnPoints(
    ['alpha', 'beta', 'gamma', 'delta'],
    ['alpha', 'close beta', 'gamma'],
    new Set(['alpha', 'gamma']),
    [0, 1, 0, 2],
    [-1, 1, -1, 1]
  ), 5);
  assert.equal(calculateTurnPoints(
    ['alpha', 'beta'],
    ['one close guess'],
    new Set(),
    [2, 2],
    [0, 0]
  ), 2);
  assert.equal(calculateTurnPoints(['alpha'], [], new Set(), [2], [-1]), 0);
});

test('a regular match ends only after the last team completes its cycle', () => {
  const room = makeRoom([2, 2, 2]);
  room.scores['team-1'] = 20;
  assert.equal(finishRegularCycle(room, 'team-1'), false);
  assert.equal(finishRegularCycle(room, 'team-3'), true);
  assert.equal(room.status, 'finished');
  assert.equal(room.winningTeam, 'team-1');
});

test('tied winning teams enter sudden death, repeat ties, then choose a winner', () => {
  const room = makeRoom([2, 2, 2]);
  room.scores['team-1'] = 20;
  room.scores['team-2'] = 20;
  room.scores['team-3'] = 10;

  assert.equal(finishRegularCycle(room, 'team-3'), true);
  assert.equal(room.status, 'sudden-death-pending');
  assert.deepEqual(room.suddenDeathTeams, ['team-1', 'team-2']);
  assert.equal(room.suddenDeathIndex, -1);
  assert.equal(advanceSuddenDeath(room), 'team-1');
  room.scores['team-1'] += 2;
  assert.equal(finishSuddenDeathTurn(room), false);
  assert.equal(advanceSuddenDeath(room), 'team-2');
  room.scores['team-2'] += 2;
  assert.equal(finishSuddenDeathTurn(room), false);
  assert.equal(room.suddenDeathIndex, -1);
  assert.equal(advanceSuddenDeath(room), 'team-1');
  room.scores['team-1'] += 1;
  assert.equal(finishSuddenDeathTurn(room), false);
  assert.equal(advanceSuddenDeath(room), 'team-2');
  assert.equal(finishSuddenDeathTurn(room), true);
  assert.equal(room.status, 'finished');
  assert.equal(room.winningTeam, 'team-1');
});
