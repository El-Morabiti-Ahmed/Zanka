import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const backendDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let serverProcess;
let apiUrl;
const clients = [];

async function findFreePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (serverProcess.exitCode !== null) throw new Error('Backend exited before it became ready.');
    try {
      const response = await fetch(`${apiUrl}/api/categories`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Backend did not become ready in time.');
}

function connectClient() {
  const socket = io(apiUrl, { autoConnect: false, reconnection: false, transports: ['websocket'] });
  clients.push(socket);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket connection timed out.')), 5000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', error => {
      clearTimeout(timer);
      reject(error);
    });
    socket.connect();
  });
}

function call(socket, event, data = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} acknowledgement timed out.`)), 5000);
    socket.emit(event, data, result => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

function waitForRoomUpdate(socket, predicate, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('room:update', onUpdate);
      reject(new Error('Expected room update was not received.'));
    }, timeout);
    const onUpdate = room => {
      if (!predicate(room)) return;
      clearTimeout(timer);
      socket.off('room:update', onUpdate);
      resolve(room);
    };
    socket.on('room:update', onUpdate);
  });
}

before(async () => {
  const port = await findFreePort();
  apiUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: backendDirectory,
    env: { ...process.env, PORT: String(port), RECONNECT_GRACE_MS: '2000' },
    stdio: 'ignore'
  });
  await waitForServer();
});

after(async () => {
  for (const socket of clients) socket.disconnect();
  if (serverProcess && serverProcess.exitCode === null) {
    serverProcess.kill();
    await once(serverProcess, 'exit');
  }
});

test('active teammates synchronize guesses and a refreshed host resumes the live turn', { timeout: 30000 }, async () => {
  const [host, teammate, teammateTwo, opponent, opponentTwo] = await Promise.all(
    Array.from({ length: 5 }, () => connectClient())
  );
  const created = await call(host, 'room:create', { username: 'Host' });
  assert.equal(created.ok, true);
  const roomCode = created.room.code;
  const playerIds = new Map([[host, created.playerId]]);
  const participants = [
    [teammate, 'Teammate'],
    [teammateTwo, 'Teammate'],
    [opponent, 'Opponent'],
    [opponentTwo, 'Opponent Two']
  ];
  for (const [socket, username] of participants) {
    const joined = await call(socket, 'room:join', { code: roomCode, username });
    assert.equal(joined.ok, true);
    playerIds.set(socket, joined.playerId);
  }
  assert.equal(new Set(playerIds.values()).size, 5);

  assert.equal((await call(host, 'room:configure', { teamCount: 2, randomized: false })).ok, true);
  for (const [socket, teamId] of [
    [host, 'team-1'],
    [teammate, 'team-1'],
    [teammateTwo, 'team-1'],
    [opponent, 'team-2'],
    [opponentTwo, 'team-2']
  ]) {
    assert.equal((await call(host, 'room:assign', { playerId: playerIds.get(socket), teamId })).ok, true);
  }

  const categories = await fetch(`${apiUrl}/api/categories`).then(response => response.json());
  const startingUpdates = clients.slice(0, 5).map(socket =>
    waitForRoomUpdate(socket, room => room.status === 'playing')
  );
  const started = await call(host, 'game:start', {
    categories: [categories[0].name],
    timerSeconds: 15
  });
  const roleRooms = await Promise.all(startingUpdates);
  assert.equal(started.ok, true);
  assert.equal(started.room.status, 'playing');
  assert.equal(started.room.currentPlayerId, created.playerId);
  assert.equal(started.room.words.length, 5);
  assert.equal(roleRooms[0].words.length, 5);
  assert.equal(roleRooms[0].usedWords, undefined);
  assert.equal(roleRooms[1].words, undefined);
  assert.equal(roleRooms[2].words, undefined);
  assert.equal(roleRooms[1].solvedWords, undefined);
  assert.equal(roleRooms[2].solvedWords, undefined);
  assert.equal(roleRooms[3].words.length, 5);
  assert.equal(roleRooms[4].words.length, 5);
  const originalDeadline = started.room.deadline;
  const targetWord = started.room.words[0];

  assert.equal((await call(host, 'game:guess', { guesses: targetWord })).error, 'The describer cannot enter guesses.');
  assert.equal((await call(opponent, 'game:guess', { guesses: targetWord })).error, 'Only the active team can enter guesses.');

  const updates = clients.slice(0, 5).map(socket =>
    waitForRoomUpdate(socket, room => room.status === 'playing' && room.solvedCount === 1)
  );
  const duplicateGuesses = await Promise.all([
    call(teammate, 'game:guess', { guesses: targetWord }),
    call(teammateTwo, 'game:guess', { guesses: targetWord })
  ]);
  assert.equal(duplicateGuesses[0].ok, true);
  assert.equal(duplicateGuesses[1].ok, true);
  assert.equal(duplicateGuesses[0].accepted + duplicateGuesses[1].accepted, 1);
  const synchronizedRooms = await Promise.all(updates);
  for (const synchronizedRoom of synchronizedRooms) {
    assert.equal(synchronizedRoom.solvedCount, 1);
  }
  assert.deepEqual(synchronizedRooms[0].solvedWords, [targetWord]);
  assert.equal(synchronizedRooms[1].solvedWords, undefined);
  assert.equal(synchronizedRooms[2].solvedWords, undefined);
  assert.deepEqual(synchronizedRooms[3].solvedWords, [targetWord]);
  assert.deepEqual(synchronizedRooms[4].solvedWords, [targetWord]);
  assert.equal((await call(teammateTwo, 'game:guess', { guesses: 'near miss answer' })).accepted, 1);

  host.disconnect();
  const disconnectedRoom = await waitForRoomUpdate(
    teammate,
    room => room.players.find(player => player.id === created.playerId)?.connected === false
  );
  assert.equal(disconnectedRoom.deadline, originalDeadline);
  const reconnectedHost = await connectClient();
  const resumed = await call(reconnectedHost, 'room:resume', { resumeToken: created.resumeToken });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.playerId, created.playerId);
  assert.equal(resumed.room.currentPlayerId, created.playerId);
  assert.equal(resumed.room.deadline, originalDeadline);

  const review = await waitForRoomUpdate(reconnectedHost, room => room.status === 'review', 18000);
  assert.equal(review.deadline, null);
  assert.deepEqual(review.solvedWords, [targetWord]);
  const typoIndex = review.guesses.indexOf('near miss answer');
  assert.notEqual(typoIndex, -1);
  const manualIndex = review.words.findIndex(word => word !== targetWord);
  const awards = Array(5).fill(0);
  const matches = Array(5).fill(-1);
  awards[manualIndex] = 1;
  matches[manualIndex] = typoIndex;
  const scored = await call(reconnectedHost, 'game:review', { awards, matchedGuesses: matches });
  assert.equal(scored.ok, true);
  assert.equal(scored.room.scores['team-1'], 3);
  assert.equal(scored.room.status, 'between-turns');
  assert.equal((await call(reconnectedHost, 'game:review', { awards, matchedGuesses: matches })).ok, false);

  const next = await call(reconnectedHost, 'game:next');
  assert.equal(next.ok, true);
  assert.equal(next.room.currentTeamId, 'team-2');
  assert.equal(next.room.currentPlayerId, playerIds.get(opponent));
  assert.equal((await call(teammate, 'game:guess', { guesses: 'not your turn' })).error, 'Only the active team can enter guesses.');
});

test('active teammates see each guess live and the turn ends when every guesser submits', async () => {
  const [host, guesserOne, guesserTwo, opponentOne, opponentTwo] = await Promise.all(
    Array.from({ length: 5 }, () => connectClient())
  );
  const created = await call(host, 'room:create', { username: 'Host' });
  const participants = [
    [guesserOne, 'Guesser One'],
    [guesserTwo, 'Guesser Two'],
    [opponentOne, 'Opponent One'],
    [opponentTwo, 'Opponent Two']
  ];
  const playerIds = new Map([[host, created.playerId]]);
  for (const [socket, username] of participants) {
    const joined = await call(socket, 'room:join', { code: created.room.code, username });
    assert.equal(joined.ok, true);
    playerIds.set(socket, joined.playerId);
  }
  assert.equal((await call(host, 'room:configure', { teamCount: 2, randomized: false })).ok, true);
  for (const [socket, teamId] of [
    [host, 'team-1'],
    [guesserOne, 'team-1'],
    [guesserTwo, 'team-1'],
    [opponentOne, 'team-2'],
    [opponentTwo, 'team-2']
  ]) {
    assert.equal((await call(host, 'room:assign', { playerId: playerIds.get(socket), teamId })).ok, true);
  }

  const categories = await fetch(`${apiUrl}/api/categories`).then(response => response.json());
  const sockets = [host, guesserOne, guesserTwo, opponentOne, opponentTwo];
  const startUpdates = sockets.map(socket => waitForRoomUpdate(socket, room => room.status === 'playing'));
  const started = await call(host, 'game:start', {
    categories: [categories[0].name],
    timerSeconds: 60
  });
  assert.equal(started.ok, true);
  const roleRooms = await Promise.all(startUpdates);
  assert.equal(roleRooms[0].currentPlayerId, created.playerId);
  const targetWord = started.room.words[0];

  const liveGuessUpdates = sockets.map(socket =>
    waitForRoomUpdate(socket, room => room.status === 'playing' && room.solvedCount === 1)
  );
  assert.equal((await call(guesserOne, 'game:guess', { guesses: targetWord })).ok, true);
  const liveRooms = await Promise.all(liveGuessUpdates);
  assert.deepEqual(liveRooms[0].guesses, [targetWord]);
  assert.deepEqual(liveRooms[1].guesses, [targetWord]);
  assert.deepEqual(liveRooms[2].guesses, [targetWord]);
  assert.equal(liveRooms[3].guesses, undefined);
  assert.equal(liveRooms[4].guesses, undefined);

  const firstSubmissionUpdates = sockets.map(socket =>
    waitForRoomUpdate(socket, room => room.status === 'playing' && room.guessersSubmitted === 1)
  );
  const firstSubmission = await call(guesserOne, 'game:submit');
  assert.equal(firstSubmission.ok, true);
  assert.equal(firstSubmission.finished, false);
  const firstSubmissionRooms = await Promise.all(firstSubmissionUpdates);
  assert.equal(firstSubmissionRooms[1].guessSubmitted, true);
  assert.equal(firstSubmissionRooms[2].guessSubmitted, false);
  assert.equal((await call(guesserOne, 'game:guess', { guesses: 'late guess' })).error, 'You already submitted your guesses.');

  const reviewUpdates = sockets.map(socket => waitForRoomUpdate(socket, room => room.status === 'review'));
  const finalSubmission = await call(guesserTwo, 'game:submit');
  assert.equal(finalSubmission.ok, true);
  assert.equal(finalSubmission.finished, true);
  const reviewRooms = await Promise.all(reviewUpdates);
  for (const room of reviewRooms) {
    assert.equal(room.deadline, null);
    assert.deepEqual(room.guesses, [targetWord]);
  }
});

test('the server configures and starts matches with two through six teams', { timeout: 30000 }, async () => {
  const categories = await fetch(`${apiUrl}/api/categories`).then(response => response.json());
  for (let teamCount = 2; teamCount <= 6; teamCount += 1) {
    const players = await Promise.all(
      Array.from({ length: teamCount * 2 }, () => connectClient())
    );
    const [host, ...others] = players;
    const created = await call(host, 'room:create', { username: `Host ${teamCount}` });
    assert.equal(created.ok, true);
    for (let index = 0; index < others.length; index += 1) {
      const joined = await call(others[index], 'room:join', {
        code: created.room.code,
        username: `Player ${index + 2}`
      });
      assert.equal(joined.ok, true);
    }

    const configured = await call(host, 'room:configure', { teamCount, randomized: true });
    assert.equal(configured.ok, true);
    assert.equal(configured.room.teams.length, teamCount);
    assert.ok(configured.room.teams.every(team => team.players.length === 2));
    const assigned = configured.room.teams.flatMap(team => team.players);
    assert.equal(new Set(assigned).size, players.length);
    assert.ok(configured.room.teams.some(team => team.players.includes(created.playerId)));

    const started = await call(host, 'game:start', {
      categories: [categories[0].name],
      timerSeconds: 15
    });
    assert.equal(started.ok, true);
    assert.equal(started.room.teams.length, teamCount);
    assert.equal(started.room.currentTeamId, 'team-1');
    assert.ok(started.room.teams[0].players.includes(started.room.currentPlayerId));

    for (const socket of players) {
      assert.equal((await call(socket, 'room:leave')).ok, true);
    }
  }
});
