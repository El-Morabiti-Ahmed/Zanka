import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Server } from 'socket.io';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  MAX_TEAMS, advanceSuddenDeath, calculateTurnPoints, canonicalWord, finishRegularCycle,
  finishSuddenDeathTurn, nextDescriber, validateTeamAssignments
} from './game-logic.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = createServer(app);
const clientOrigins = process.env.CLIENT_ORIGIN?.split(',').map(origin => origin.trim()).filter(Boolean);
const allowedOrigins = clientOrigins?.length ? clientOrigins : true;
const io = new Server(server, { cors: { origin: allowedOrigins } });
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.get('/', (req, res) => {
  const frontendOrigin = clientOrigins?.[0] || `http://${req.hostname}:5173`;
  res.redirect(302, frontendOrigin);
});
const categoryFile = path.join(here, 'data', 'categories.json');
const rooms = new Map();
const timers = new Map();
const resumeTokens = new Map();
const disconnectTimers = new Map();
const reconnectGraceMs = Math.max(1000, Number(process.env.RECONNECT_GRACE_MS) || 30000);
const publicRoom = (room, viewerId) => {
  const viewer = room.players.get(viewerId);
  const isPlaying = room.status === 'playing';
  const canSeeWords = !isPlaying || viewerId === room.currentPlayerId || viewer?.teamId !== room.currentTeamId;
  const activeTeam = room.teams.find(team => team.id === room.currentTeamId);
  const guessers = isPlaying
    ? activeTeam?.players.filter(id => id !== room.currentPlayerId && room.players.get(id)?.connected) || []
    : [];
  return {
  serverNow: Date.now(),
  code: room.code, hostId: room.hostId,
  status: room.status,
  players: [...room.players.values()].map(({ id, username, teamId, connected }) => ({ id, username, teamId, connected })),
  teams: room.teams, teamCount: room.teamCount, randomized: room.randomized, currentPlayerId: room.currentPlayerId,
  needsPlayers: room.needsPlayers,
  settings: room.settings, round: room.round, currentTeamId: room.currentTeamId,
  winningTeam: room.winningTeam, suddenDeath: room.suddenDeath, categories: room.categories,
  words: canSeeWords && ['playing', 'review', 'sudden-death-review'].includes(room.status) ? room.words : undefined,
  guesses: ['review', 'sudden-death-review'].includes(room.status)
    || (isPlaying && viewer?.teamId === room.currentTeamId) ? room.guesses : undefined,
  guessSubmitted: isPlaying && room.submittedGuessers.has(viewerId),
  guessersSubmitted: guessers.filter(id => room.submittedGuessers.has(id)).length,
  guessersTotal: guessers.length,
  solvedWords: canSeeWords && ['playing', 'review', 'sudden-death-review'].includes(room.status)
    ? room.words.filter(word => room.solvedWords.has(canonicalWord(word)))
    : undefined,
  solvedCount: room.status === 'playing'
    ? room.words.filter(word => room.solvedWords.has(canonicalWord(word))).length
    : undefined,
  wordsInTurn: room.words.length,
  deadline: room.deadline, scores: room.scores
  };
};
const broadcast = room => {
  for (const player of room.players.values()) {
    if (player.connected && player.socketId) io.to(player.socketId).emit('room:update', publicRoom(room, player.id));
  }
};
const stopTimer = room => { clearTimeout(timers.get(room.code)); timers.delete(room.code); };
const roomFor = (socket, code = socket.data.roomCode) => {
  const room = rooms.get(String(code || '').toUpperCase());
  const player = room?.players.get(socket.data.playerId);
  if (!room || !player || !player.connected || player.socketId !== socket.id) throw new Error('Room or player not found.');
  return room;
};
const hostFor = (socket, room) => { if (room.hostId !== socket.data.playerId) throw new Error('Only the host can do that.'); };
const shuffle = items => {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};
const clearTurn = room => {
  stopTimer(room);
  room.status = 'lobby';
  room.deadline = null;
  room.words = [];
  room.currentPlayerId = null;
  room.usedWords = [];
};
function returnToLobby(room) {
  clearTurn(room);
  room.guesses = [];
  room.guessKeys = new Set();
  room.submittedGuessers = new Set();
  room.solvedWords = new Set();
  room.currentTeamId = null;
  room.currentTeamIndex = 0;
  room.suddenDeath = false;
  room.suddenDeathTeams = [];
  room.suddenDeathIndex = -1;
  room.winningTeam = null;
  room.needsPlayers = true;
}
function tokenFor(playerId, roomCode) {
  const token = randomBytes(32).toString('hex');
  resumeTokens.set(token, { playerId, roomCode });
  return token;
}
function clearPlayerDisconnectTimer(roomCode, playerId) {
  const key = `${roomCode}:${playerId}`;
  clearTimeout(disconnectTimers.get(key));
  disconnectTimers.delete(key);
}
function clearPlayerToken(playerId, roomCode) {
  for (const [token, session] of resumeTokens) {
    if (session.playerId === playerId && session.roomCode === roomCode) resumeTokens.delete(token);
  }
}
async function getCategories() { return JSON.parse(await readFile(categoryFile, 'utf8')); }
function normalizeCategories(input) {
  if (!Array.isArray(input)) throw new Error('Provide categories with a name and an array of words.');
  const names = new Set();
  const normalized = input.map(category => {
    if (!category || typeof category.name !== 'string' || !category.name.trim() || !Array.isArray(category.words) || category.words.some(word => typeof word !== 'string')) {
      throw new Error('Provide categories with a name and an array of words.');
    }
    const name = category.name.trim();
    const nameKey = name.toLowerCase();
    if (names.has(nameKey)) throw new Error('Category names must be unique.');
    names.add(nameKey);
    const seenWords = new Set();
    const words = category.words.map(word => word.trim()).filter(Boolean);
    if (words.some(word => word.length > 60 || /[,\r\n]/.test(word))) throw new Error('Words must be 60 characters or fewer and cannot contain commas or line breaks.');
    return { name, words: words.filter(word => {
      const key = canonicalWord(word);
      if (seenWords.has(key)) return false;
      seenWords.add(key);
      return true;
    }) };
  });
  const distinctWords = new Set(normalized.flatMap(category => category.words.map(canonicalWord)));
  if (distinctWords.size < 5) throw new Error('Categories must contain at least five unique words in total.');
  return normalized;
}
function nextTurn(room) {
  const team = room.teams.find(t => t.id === room.currentTeamId);
  if (!team || team.players.filter(id => room.players.get(id)?.connected).length < 2) {
    throw new Error('Each team needs at least two connected players to continue.');
  }
  room.usedWords.push(...room.words);
  room.currentPlayerId = nextDescriber(team, room.previousDescribers[team.id], room.players);
  if (!room.currentPlayerId) throw new Error('No connected describer is available.');
  room.previousDescribers[team.id] = room.currentPlayerId;
  const used = new Set(room.usedWords.map(canonicalWord));
  const pool = room.allWords.filter(word => !used.has(canonicalWord(word)));
  if (pool.length < 5) { room.usedWords = []; pool.push(...room.allWords); }
  room.words = shuffle(pool).slice(0, 5);
  room.guesses = [];
  room.guessKeys = new Set();
  room.submittedGuessers = new Set();
  room.solvedWords = new Set();
  room.status = 'playing';
  room.deadline = Date.now() + room.settings.timerSeconds * 1000;
  const code = room.code;
  stopTimer(room);
  const timer = setTimeout(() => {
    if (timers.get(code) !== timer) return;
    timers.delete(code);
    if (rooms.get(code) !== room || room.status !== 'playing') return;
    room.status = 'review'; room.deadline = null; broadcast(room);
  }, room.settings.timerSeconds * 1000);
  timers.set(code, timer);
}
app.get('/api/categories', async (_req, res) => { try { res.json(await getCategories()); } catch { res.status(500).json({ error: 'Could not load categories.' }); } });
app.put('/api/categories', async (req, res) => {
  try {
    const categories = normalizeCategories(req.body);
    await writeFile(categoryFile, JSON.stringify(categories, null, 2) + '\n');
    res.json(categories);
  } catch (error) { res.status(error.message?.startsWith('Provide categories') || error.message?.startsWith('Category names') || error.message?.startsWith('Words must') || error.message?.startsWith('Categories must') ? 400 : 500).json({ error: error.message || 'Could not save categories.' }); }
});
function removePlayer(room, playerId, socket) {
  const player = room.players.get(playerId);
  if (!player) return;

  clearPlayerDisconnectTimer(room.code, playerId);
  clearPlayerToken(playerId, room.code);
  const wasDescriber = room.currentPlayerId === playerId;
  const oldTeamId = player.teamId;
  const oldTeamPlayers = room.teams.find(team => team.id === oldTeamId)?.players || [];
  room.players.delete(playerId);
  room.teams.forEach(team => { team.players = team.players.filter(id => id !== playerId); });
  if (oldTeamId && room.previousDescribers?.[oldTeamId] === playerId) {
    const removedIndex = oldTeamPlayers.indexOf(playerId);
    const previousPlayer = Array.from({ length: oldTeamPlayers.length }, (_, offset) =>
      oldTeamPlayers[(removedIndex - offset - 1 + oldTeamPlayers.length) % oldTeamPlayers.length]
    ).find(id => room.players.has(id));
    room.previousDescribers[oldTeamId] = previousPlayer;
  }

  if (room.hostId === playerId) {
    room.hostId = [...room.players.values()].find(candidate => candidate.connected)?.id
      || room.players.keys().next().value;
  }
  if (!room.players.size) {
    stopTimer(room);
    rooms.delete(room.code);
    if (socket) socket.leave(room.code);
    return;
  }

  const liveStatuses = ['starting', 'playing', 'review', 'sudden-death-review', 'between-turns', 'sudden-death-pending'];
  const teamsNeedPlayers = room.teams.some(team => team.players.filter(id => room.players.get(id)?.connected).length < 2);
  if (liveStatuses.includes(room.status) && teamsNeedPlayers) {
    returnToLobby(room);
  } else if (wasDescriber && room.status === 'playing') {
    const team = room.teams.find(item => item.id === oldTeamId);
    const removedIndex = oldTeamPlayers.indexOf(playerId);
    const nextPlayer = Array.from({ length: oldTeamPlayers.length }, (_, offset) =>
      oldTeamPlayers[(removedIndex + offset + 1) % oldTeamPlayers.length]
    ).find(id => room.players.get(id)?.connected && team?.players.includes(id));
    if (nextPlayer) {
      room.currentPlayerId = nextPlayer;
      room.previousDescribers[team.id] = nextPlayer;
    } else {
      returnToLobby(room);
    }
  }
  if (socket) {
    socket.leave(room.code);
    socket.data.roomCode = null;
    socket.data.playerId = null;
  }
  broadcast(room);
}

function removePlayerFromRoom(socket) {
  const room = rooms.get(socket.data.roomCode);
  const playerId = socket.data.playerId;
  if (!room || !playerId || room.players.get(playerId)?.socketId !== socket.id) {
    socket.data.roomCode = null;
    socket.data.playerId = null;
    return;
  }
  removePlayer(room, playerId, socket);
}

function disconnectPlayer(socket) {
  const room = rooms.get(socket.data.roomCode);
  const playerId = socket.data.playerId;
  const player = room?.players.get(playerId);
  if (!room || !player || player.socketId !== socket.id) return;

  player.connected = false;
  player.socketId = null;
  const key = `${room.code}:${playerId}`;
  const timer = setTimeout(() => {
    if (disconnectTimers.get(key) !== timer) return;
    disconnectTimers.delete(key);
    if (rooms.get(room.code) === room && room.players.get(playerId)?.connected === false) {
      removePlayer(room, playerId);
    }
  }, reconnectGraceMs);
  disconnectTimers.set(key, timer);
  broadcast(room);
}
io.on('connection', socket => {
  const ack = (callback, fn) => {
    try { callback?.({ ok: true, ...fn() }); }
    catch (error) { callback?.({ ok: false, error: error.message || 'Something went wrong.' }); }
  };
  const makePlayer = username => ({
    id: randomUUID(),
    socketId: socket.id,
    username: String(username).trim().slice(0, 24),
    teamId: null,
    connected: true
  });
  const joinRoom = (room, player) => {
    room.players.set(player.id, player);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    socket.data.playerId = player.id;
  };

  socket.on('room:create', ({ username } = {}, cb) => ack(cb, () => {
    if (!String(username || '').trim()) throw new Error('Enter a session name.');
    if (socket.data.roomCode) removePlayerFromRoom(socket);
    let code;
    do { code = randomInt(100000, 999999).toString(); } while (rooms.has(code));
    const player = makePlayer(username);
    const room = {
      code,
      hostId: player.id,
      players: new Map(),
      teams: [
        { id: 'team-1', name: 'Team 1', players: [] },
        { id: 'team-2', name: 'Team 2', players: [] }
      ],
      teamCount: 2,
      randomized: false,
      status: 'lobby',
      settings: { timerSeconds: 60, targetScore: 20 },
      round: 1,
      usedWords: [],
      words: [],
      guesses: [],
      guessKeys: new Set(),
      submittedGuessers: new Set(),
      solvedWords: new Set(),
      needsPlayers: false,
      scores: {},
      categories: [],
      allWords: [],
      suddenDeath: false,
      winningTeam: null
    };
    rooms.set(code, room);
    joinRoom(room, player);
    const resumeToken = tokenFor(player.id, code);
    broadcast(room);
    return { room: publicRoom(room, player.id), playerId: player.id, resumeToken };
  }));

  socket.on('room:join', ({ code, username } = {}, cb) => ack(cb, () => {
    const room = rooms.get(String(code || '').trim().toUpperCase());
    if (!room || room.status !== 'lobby') throw new Error('That room is unavailable or the game has already started.');
    if (!String(username || '').trim()) throw new Error('Enter a session name.');
    if (socket.data.roomCode === room.code) throw new Error('You are already in that room.');
    if (socket.data.roomCode) removePlayerFromRoom(socket);
    const player = makePlayer(username);
    joinRoom(room, player);
    const resumeToken = tokenFor(player.id, room.code);
    broadcast(room);
    return { room: publicRoom(room, player.id), playerId: player.id, resumeToken };
  }));

  socket.on('room:resume', ({ resumeToken } = {}, cb) => ack(cb, () => {
    const savedSession = resumeTokens.get(resumeToken);
    const room = savedSession && rooms.get(savedSession.roomCode);
    const player = room?.players.get(savedSession.playerId);
    if (!resumeToken || !player) throw new Error('That saved room session is no longer available.');
    if (socket.data.roomCode
      && (socket.data.roomCode !== room.code || socket.data.playerId !== player.id)) {
      removePlayerFromRoom(socket);
    }
    clearPlayerDisconnectTimer(room.code, player.id);
    player.connected = true;
    player.socketId = socket.id;
    socket.join(room.code);
    socket.data.roomCode = room.code;
    socket.data.playerId = player.id;
    broadcast(room);
    return { room: publicRoom(room, player.id), playerId: player.id, resumeToken };
  }));

  socket.on('room:configure', (data = {}, cb) => ack(cb, () => {
    const room = roomFor(socket);
    hostFor(socket, room);
    if (room.status !== 'lobby') throw new Error('Team settings can only be changed in the lobby.');
    const count = Number(data.teamCount);
    if (!Number.isInteger(count) || count < 2 || count > MAX_TEAMS) throw new Error('Choose between two and six teams.');
    if (count > Math.max(2, Math.floor(room.players.size / 2))) throw new Error('There are not enough players for that many teams.');
    room.teamCount = count;
    room.randomized = Boolean(data.randomized);
    const previous = new Map(room.teams.map(team => [
      team.id,
      { name: team.name, players: team.players.filter(id => room.players.has(id)) }
    ]));
    room.teams = Array.from({ length: count }, (_, index) => {
      const id = `team-${index + 1}`;
      const old = previous.get(id);
      return { id, name: old?.name || `Team ${index + 1}`, players: old?.players || [] };
    });
    if (room.randomized) {
      const players = shuffle([...room.players.keys()]);
      room.teams.forEach(team => { team.players = []; });
      players.forEach((id, index) => {
        const team = room.teams[index % count];
        team.players.push(id);
        room.players.get(id).teamId = team.id;
      });
    }
    for (const player of room.players.values()) {
      if (!room.teams.some(team => team.players.includes(player.id))) player.teamId = null;
    }
    broadcast(room);
    return { room: publicRoom(room, socket.data.playerId) };
  }));

  socket.on('room:assign', ({ playerId, teamId } = {}, cb) => ack(cb, () => {
    const room = roomFor(socket);
    hostFor(socket, room);
    if (room.status !== 'lobby') throw new Error('Players can only be assigned in the lobby.');
    const player = room.players.get(playerId);
    const team = room.teams.find(item => item.id === teamId);
    if (!player || !team) throw new Error('Choose a player and a team.');
    room.teams.forEach(item => { item.players = item.players.filter(id => id !== playerId); });
    team.players.push(playerId);
    player.teamId = team.id;
    broadcast(room);
    return { room: publicRoom(room, socket.data.playerId) };
  }));

  socket.on('room:kick', ({ playerId } = {}, cb) => ack(cb, () => {
    const room = roomFor(socket);
    hostFor(socket, room);
    if (room.status !== 'lobby' || playerId === room.hostId) throw new Error('You cannot remove that player.');
    const kickedPlayer = room.players.get(playerId);
    if (!kickedPlayer) throw new Error('Choose a player and a team.');
    if (kickedPlayer.connected) {
      const kickedSocket = io.sockets.sockets.get(kickedPlayer.socketId);
      io.to(kickedPlayer.socketId).emit('room:kicked');
      if (kickedSocket) {
        kickedSocket.leave(room.code);
        kickedSocket.data.roomCode = null;
        kickedSocket.data.playerId = null;
      }
    }
    removePlayer(room, playerId);
    return { room: publicRoom(room, socket.data.playerId) };
  }));

  socket.on('game:start', async (data = {}, cb) => {
    try {
      const room = roomFor(socket);
      hostFor(socket, room);
      if (room.status !== 'lobby') throw new Error('The game is already running.');
      const assignmentError = validateTeamAssignments(room);
      if (assignmentError) throw new Error(assignmentError);
      if ([...room.players.values()].some(player => !player.connected)) {
        throw new Error('Wait for all players to reconnect before starting.');
      }
      room.status = 'starting';
      try { await startRoom(room, data.categories, data.timerSeconds); }
      catch (error) { if (room.status === 'starting') room.status = 'lobby'; throw error; }
      cb?.({ ok: true, room: publicRoom(room, socket.data.playerId) });
    } catch (error) {
      cb?.({ ok: false, error: error.message || 'Could not start the game.' });
    }
  });

  async function startRoom(room, selected, timerSeconds) {
    if (!Array.isArray(selected)) throw new Error('Choose categories with at least five unique words.');
    const categories = await getCategories();
    if (room.status !== 'starting' || validateTeamAssignments(room)
      || [...room.players.values()].some(player => !player.connected)) {
      throw new Error('Players changed while the game was starting. Check team assignments and try again.');
    }
    const chosen = categories.filter(category => selected.includes(category.name));
    const words = [];
    const seenWords = new Set();
    for (const word of chosen.flatMap(category => category.words)) {
      const key = canonicalWord(word);
      if (!seenWords.has(key)) {
        seenWords.add(key);
        words.push(word.trim());
      }
    }
    if (words.length < 5) throw new Error('Choose categories with at least five unique words.');

    room.categories = chosen.map(category => category.name);
    room.allWords = words;
    room.settings.timerSeconds = Math.max(15, Math.min(180, Math.trunc(Number(timerSeconds) || 60)));
    room.settings.targetScore = 20;
    room.scores = Object.fromEntries(room.teams.map(team => [team.id, 0]));
    room.round = 1;
    room.suddenDeath = false;
    room.usedWords = [];
    room.currentTeamIndex = 0;
    room.currentTeamId = room.teams[0].id;
    room.previousDescribers = Object.create(null);
    room.needsPlayers = false;
    nextTurn(room);
    broadcast(room);
  }

  socket.on('game:guess', ({ guesses } = {}, cb) => ack(cb, () => {
    const room = roomFor(socket);
    if (room.status !== 'playing' || Date.now() >= room.deadline) {
      if (room.status === 'playing') {
        stopTimer(room);
        room.status = 'review';
        room.deadline = null;
        broadcast(room);
      }
      throw new Error('The turn is over.');
    }
    const playerId = socket.data.playerId;
    const team = room.teams.find(item => item.id === room.currentTeamId);
    if (!team?.players.includes(playerId)) throw new Error('Only the active team can enter guesses.');
    if (room.currentPlayerId === playerId) throw new Error('The describer cannot enter guesses.');
    if (room.submittedGuessers.has(playerId)) throw new Error('You already submitted your guesses.');
    if (room.solvedWords.size === room.words.length) throw new Error('All five words have already been solved.');
    if (typeof guesses !== 'string') throw new Error('Enter guesses as text.');

    let accepted = 0;
    const submitted = guesses.slice(0, 600).split(/[,\r\n]+/).map(value => value.trim().slice(0, 60)).filter(Boolean);
    for (const guess of submitted) {
      const key = canonicalWord(guess);
      if (room.guessKeys.has(key)) continue;
      room.guessKeys.add(key);
      room.guesses.push(guess);
      accepted += 1;
      if (room.words.some(word => canonicalWord(word) === key)) room.solvedWords.add(key);
    }
    if (accepted) broadcast(room);
    return {
      accepted,
      solvedCount: room.words.filter(word => room.solvedWords.has(canonicalWord(word))).length
    };
  }));

  socket.on('game:submit', (_data, cb) => ack(cb, () => {
    const room = roomFor(socket);
    if (room.status !== 'playing' || Date.now() >= room.deadline) {
      if (room.status === 'playing') {
        stopTimer(room);
        room.status = 'review';
        room.deadline = null;
        broadcast(room);
      }
      throw new Error('The turn is over.');
    }
    const playerId = socket.data.playerId;
    const team = room.teams.find(item => item.id === room.currentTeamId);
    if (!team?.players.includes(playerId)) throw new Error('Only the active team can enter guesses.');
    if (room.currentPlayerId === playerId) throw new Error('The describer cannot enter guesses.');
    if (!room.submittedGuessers.has(playerId)) room.submittedGuessers.add(playerId);

    const activeGuessers = team.players.filter(id =>
      id !== room.currentPlayerId && room.players.get(id)?.connected
    );
    if (activeGuessers.length && activeGuessers.every(id => room.submittedGuessers.has(id))) {
      stopTimer(room);
      room.status = 'review';
      room.deadline = null;
    }
    broadcast(room);
    return {
      guessSubmitted: true,
      guessersSubmitted: activeGuessers.filter(id => room.submittedGuessers.has(id)).length,
      guessersTotal: activeGuessers.length,
      finished: room.status === 'review'
    };
  }));

  socket.on('game:review', ({ awards, matchedGuesses } = {}, cb) => ack(cb, () => {
    const room = roomFor(socket);
    hostFor(socket, room);
    if (!['review', 'sudden-death-review'].includes(room.status)) throw new Error('The round is not ready to score.');
    const teamId = room.currentTeamId;
    const points = calculateTurnPoints(room.words, room.guesses, room.solvedWords, awards, matchedGuesses);
    room.scores[teamId] = (room.scores[teamId] || 0) + points;

    if (room.suddenDeath) {
      finishSuddenDeathTurn(room);
      broadcast(room);
      return { room: publicRoom(room, socket.data.playerId) };
    }
    if (finishRegularCycle(room, teamId)) {
      if (room.status === 'finished') stopTimer(room);
      broadcast(room);
      return { room: publicRoom(room, socket.data.playerId) };
    }
    room.currentTeamIndex = (room.currentTeamIndex + 1) % room.teams.length;
    if (room.currentTeamIndex === 0) room.round += 1;
    room.currentTeamId = room.teams[room.currentTeamIndex].id;
    room.status = 'between-turns';
    broadcast(room);
    return { room: publicRoom(room, socket.data.playerId) };
  }));

  socket.on('game:next', (_data, cb) => ack(cb, () => {
    const room = roomFor(socket);
    hostFor(socket, room);
    if (!['between-turns', 'sudden-death-pending'].includes(room.status)) {
      throw new Error('No next turn is waiting.');
    }
    if (room.suddenDeath && room.status === 'sudden-death-pending') {
      if (!advanceSuddenDeath(room)) throw new Error('No next sudden-death team is waiting.');
    }
    try { nextTurn(room); }
    catch (error) {
      returnToLobby(room);
      broadcast(room);
      throw error;
    }
    broadcast(room);
    return { room: publicRoom(room, socket.data.playerId) };
  }));

  socket.on('disconnect', () => disconnectPlayer(socket));
  socket.on('room:leave', (_data, cb) => ack(cb, () => {
    removePlayerFromRoom(socket);
    return {};
  }));
});
const port = Number(process.env.PORT || 3001);
server.listen(port, () => console.log(`Game server listening on http://localhost:${port}`));
