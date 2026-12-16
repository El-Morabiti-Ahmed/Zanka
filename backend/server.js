import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Server } from 'socket.io';
import { randomInt } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = createServer(app);
const io = new Server(server, { cors: { origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173' } });
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.get('/', (req, res) => {
  const frontendOrigin = process.env.CLIENT_ORIGIN || `http://${req.hostname}:5173`;
  res.redirect(302, frontendOrigin);
});
const categoryFile = path.join(here, 'data', 'categories.json');
const rooms = new Map();
const timers = new Map();
const publicRoom = room => ({
  code: room.code, hostId: room.hostId, status: room.status, players: [...room.players.values()],
  teams: room.teams, teamCount: room.teamCount, randomized: room.randomized, currentPlayerId: room.currentPlayerId,
  settings: room.settings, round: room.round, usedWords: room.usedWords, currentTeamId: room.currentTeamId,
  winningTeam: room.winningTeam, suddenDeath: room.suddenDeath, categories: room.categories,
  words: ['review', 'sudden-death-review'].includes(room.status) ? room.words : undefined,
  guesses: ['review', 'sudden-death-review'].includes(room.status) ? room.guesses : undefined,
  solvedCount: room.status === 'playing' ? room.words.filter(word => room.guesses.some(guess => String(guess).trim().toLocaleLowerCase() === word.toLocaleLowerCase())).length : undefined,
  wordIndex: room.wordIndex, wordsInTurn: room.words.length,
  deadline: room.deadline, scores: room.scores
});
const broadcast = room => {
  io.to(room.code).emit('room:update', publicRoom(room));
  if (room.status === 'playing' && room.currentPlayerId) io.to(room.currentPlayerId).emit('room:clues', room.words);
};
const stopTimer = room => { clearTimeout(timers.get(room.code)); timers.delete(room.code); };
const roomFor = (socket, code = socket.data.roomCode) => {
  const room = rooms.get(String(code || '').toUpperCase());
  if (!room || !room.players.has(socket.id)) throw new Error('Room or player not found.');
  return room;
};
const hostFor = (socket, room) => { if (room.hostId !== socket.id) throw new Error('Only the host can do that.'); };
const shuffle = items => [...items].sort(() => Math.random() - 0.5);
const clearTurn = room => { stopTimer(room); room.status = 'lobby'; room.deadline = null; room.words = []; room.wordIndex = 0; room.currentPlayerId = null; room.usedWords = []; };
async function getCategories() { return JSON.parse(await readFile(categoryFile, 'utf8')); }
function nextTurn(room) {
  const team = room.teams.find(t => t.id === room.currentTeamId);
  if (!team || team.players.length < 2) return;
  room.usedWords.push(...room.words);
  const oldIndex = team.players.findIndex(id => id === room.previousDescriberId);
  room.currentPlayerId = team.players[(oldIndex + 1 + team.players.length) % team.players.length];
  room.previousDescriberId = room.currentPlayerId;
  const pool = room.allWords.filter(word => !room.usedWords.includes(word));
  if (pool.length < 5) { room.usedWords = []; pool.push(...room.allWords); }
  room.words = shuffle(pool).slice(0, 5);
  room.guesses = [];
  room.wordIndex = 0;
  room.status = 'playing';
  room.deadline = Date.now() + room.settings.timerSeconds * 1000;
  const code = room.code;
  timers.set(code, setTimeout(() => {
    if (rooms.get(code) !== room || room.status !== 'playing') return;
    room.status = 'review'; room.deadline = null; broadcast(room);
  }, room.settings.timerSeconds * 1000));
}
function endMatch(room, justFinishedTeamId) {
  const high = Math.max(...Object.values(room.scores));
  const leaders = room.teams.filter(team => room.scores[team.id] === high);
  if (room.teams.at(-1)?.id !== justFinishedTeamId || high < room.settings.targetScore) return false;
  if (leaders.length === 1) {
    room.status = 'finished'; room.winningTeam = leaders[0].id; stopTimer(room); return true;
  }
  if (leaders.length > 1) {
    room.suddenDeath = true; room.suddenDeathTeams = leaders.map(team => team.id); room.suddenDeathIndex = 0;
    room.currentTeamId = room.suddenDeathTeams[0]; room.status = 'sudden-death-pending'; room.round += 1; return true;
  }
  return false;
}
app.get('/api/categories', async (_req, res) => { try { res.json(await getCategories()); } catch { res.status(500).json({ error: 'Could not load categories.' }); } });
app.put('/api/categories', async (req, res) => {
  try {
    const categories = req.body;
    if (!Array.isArray(categories) || categories.some(c => typeof c.name !== 'string' || !c.name.trim() || !Array.isArray(c.words) || c.words.some(w => typeof w !== 'string'))) return res.status(400).json({ error: 'Provide categories with a name and an array of words.' });
    await writeFile(categoryFile, JSON.stringify(categories.map(c => ({ name: c.name.trim(), words: c.words.map(w => w.trim()).filter(Boolean) })), null, 2) + '\n');
    res.json(categories);
  } catch { res.status(500).json({ error: 'Could not save categories.' }); }
});
io.on('connection', socket => {
  const ack = (callback, fn) => { try { const result = fn(); callback?.({ ok: true, ...result }); } catch (error) { callback?.({ ok: false, error: error.message || 'Something went wrong.' }); } };
  socket.on('room:create', ({ username }, cb) => ack(cb, () => {
    if (!String(username || '').trim()) throw new Error('Enter a session name.');
    let code; do { code = randomInt(100000, 999999).toString(); } while (rooms.has(code));
    const player = { id: socket.id, username: String(username).trim().slice(0, 24), teamId: null };
    const room = { code, hostId: socket.id, players: new Map([[socket.id, player]]), teams: [{ id: 'team-1', name: 'Team 1', players: [] }, { id: 'team-2', name: 'Team 2', players: [] }], teamCount: 2, randomized: false,
      status: 'lobby', settings: { timerSeconds: 60, targetScore: 20 }, round: 1, usedWords: [], words: [], guesses: [], wordIndex: 0,
      scores: {}, categories: [], allWords: [], suddenDeath: false, winningTeam: null };
    rooms.set(code, room); socket.join(code); socket.data.roomCode = code; broadcast(room); return { room: publicRoom(room) };
  }));
  socket.on('room:join', ({ code, username }, cb) => ack(cb, () => {
    const room = rooms.get(String(code || '').trim().toUpperCase());
    if (!room || room.status === 'finished') throw new Error('That room is unavailable.');
    if (!String(username || '').trim()) throw new Error('Enter a session name.');
    if (room.players.size >= 40) throw new Error('This room is full.');
    const player = { id: socket.id, username: String(username).trim().slice(0, 24), teamId: null };
    room.players.set(socket.id, player); socket.join(room.code); socket.data.roomCode = room.code; broadcast(room); return { room: publicRoom(room) };
  }));
  socket.on('room:configure', (data, cb) => ack(cb, () => {
    const room = roomFor(socket); hostFor(socket, room);
    if (room.status !== 'lobby') throw new Error('Team settings can only be changed in the lobby.');
    const count = Math.max(2, Math.min(10, Math.trunc(Number(data.teamCount) || 2)));
    room.teamCount = count; room.randomized = Boolean(data.randomized);
    const previous = new Map(room.teams.map(t => [t.id, { name: t.name, players: t.players.filter(id => room.players.has(id)) }]));
    room.teams = Array.from({ length: count }, (_, i) => ({ id: `team-${i + 1}`, name: previous.get(`team-${i + 1}`)?.name || `Team ${i + 1}`, players: previous.get(`team-${i + 1}`)?.players || [] }));
    if (room.randomized) { const players = shuffle([...room.players.keys()]); room.teams.forEach(t => { t.players = []; }); players.forEach((id, i) => { room.teams[i % count].players.push(id); room.players.get(id).teamId = room.teams[i % count].id; }); }
    for (const player of room.players.values()) if (!room.teams.some(t => t.players.includes(player.id))) player.teamId = null;
    broadcast(room); return { room: publicRoom(room) };
  }));
  socket.on('room:assign', ({ playerId, teamId }, cb) => ack(cb, () => {
    const room = roomFor(socket); hostFor(socket, room);
    if (room.status !== 'lobby') throw new Error('Players can only be assigned in the lobby.');
    const player = room.players.get(playerId); const team = room.teams.find(t => t.id === teamId);
    if (!player || !team) throw new Error('Choose a player and a team.');
    room.teams.forEach(t => { t.players = t.players.filter(id => id !== playerId); }); team.players.push(playerId); player.teamId = team.id; broadcast(room); return { room: publicRoom(room) };
  }));
  socket.on('room:kick', ({ playerId }, cb) => ack(cb, () => {
    const room = roomFor(socket); hostFor(socket, room);
    if (room.status !== 'lobby' || playerId === room.hostId) throw new Error('You cannot remove that player.');
    room.players.delete(playerId); room.teams.forEach(t => { t.players = t.players.filter(id => id !== playerId); }); io.to(playerId).emit('room:kicked'); broadcast(room); return { room: publicRoom(room) };
  }));
  socket.on('game:start', async (data, cb) => {
    try {
      const room = roomFor(socket); hostFor(socket, room);
      if (room.status !== 'lobby') throw new Error('The game is already running.');
      if (room.players.size < 4 || room.teams.length < 2 || room.teams.some(t => t.players.length < 2)) throw new Error('You need at least two teams with two players each.');
      await startRoom(room, data.categories || [], data.timerSeconds);
      cb?.({ ok: true, room: publicRoom(room) });
    } catch (error) { cb?.({ ok: false, error: error.message || 'Could not start the game.' }); }
  });
  async function startRoom(room, selected, timer) {
    const categories = await getCategories();
    const chosen = categories.filter(c => selected.includes(c.name));
    const words = [...new Set(chosen.flatMap(c => c.words))];
    if (!words.length) throw new Error('Choose at least one category with words.');
    room.categories = chosen.map(c => c.name); room.allWords = words;
    room.settings.timerSeconds = Math.max(15, Math.min(180, Number(timer) || 60)); room.settings.targetScore = 20;
    room.scores = Object.fromEntries(room.teams.map(t => [t.id, 0])); room.round = 1; room.suddenDeath = false; room.usedWords = [];
    room.currentTeamIndex = 0; room.currentTeamId = room.teams[0].id; room.previousDescriberId = null;
    nextTurn(room); broadcast(room); return true;
  }
  socket.on('game:review', ({ awards }, cb) => ack(cb, () => {
    const room = roomFor(socket); hostFor(socket, room);
    if (!['review', 'sudden-death-review'].includes(room.status)) throw new Error('The round is not ready to score.');
    const teamId = room.currentTeamId;
    const points = room.words.reduce((sum, _, i) => sum + (Number(awards?.[i]) === 2 ? 2 : Number(awards?.[i]) === 1 ? 1 : 0), 0);
    room.scores[teamId] = (room.scores[teamId] || 0) + points;
    if (room.suddenDeath) {
      if (room.suddenDeathIndex < room.suddenDeathTeams.length - 1) room.status = 'sudden-death-pending';
      else {
        const high = Math.max(...room.suddenDeathTeams.map(id => room.scores[id] || 0));
        const leaders = room.suddenDeathTeams.filter(id => (room.scores[id] || 0) === high);
        room.suddenDeathTeams = leaders;
        if (leaders.length === 1) { room.suddenDeath = false; room.status = 'finished'; room.winningTeam = leaders[0]; }
        else { room.status = 'sudden-death-pending'; room.suddenDeathIndex = -1; room.round += 1; }
      }
      broadcast(room); return { room: publicRoom(room) };
    }
    if (endMatch(room, teamId)) { broadcast(room); return { room: publicRoom(room) }; }
    room.currentTeamIndex = (room.currentTeamIndex + 1) % room.teams.length;
    if (room.currentTeamIndex === 0) room.round += 1;
    room.currentTeamId = room.teams[room.currentTeamIndex].id;
    room.status = 'between-turns'; broadcast(room); return { room: publicRoom(room) };
  }));
  socket.on('game:guess', ({ guesses }, cb) => ack(cb, () => {
    const room = roomFor(socket);
    if (room.status !== 'playing') throw new Error('The turn is over.');
    if (room.players.get(socket.id)?.teamId !== room.currentTeamId) throw new Error('Only the active team can enter guesses.');
    room.guesses = String(guesses || '').split(/[,\r\n]+/).map(s => s.trim().slice(0, 60)).filter(Boolean).slice(0, 10);
    broadcast(room); return {};
  }));
  socket.on('game:next-word', cb => ack(cb, () => {
    const room = roomFor(socket);
    if (room.status !== 'playing' || room.currentPlayerId !== socket.id) throw new Error('Only the describer can move to the next word.');
    if (room.wordIndex >= room.words.length - 1) {
      stopTimer(room); room.status = room.suddenDeath ? 'sudden-death-review' : 'review'; room.deadline = null;
    } else room.wordIndex += 1;
    broadcast(room); return { room: publicRoom(room) };
  }));
  socket.on('game:next', (cb) => ack(cb, () => {
    const room = roomFor(socket); hostFor(socket, room);
    if (!['between-turns', 'sudden-death-pending'].includes(room.status)) throw new Error('No next turn is waiting.');
    if (room.suddenDeath && room.status === 'sudden-death-pending') {
      room.suddenDeathIndex += 1;
      room.currentTeamId = room.suddenDeathTeams[room.suddenDeathIndex];
    }
    nextTurn(room); broadcast(room); return { room: publicRoom(room) };
  }));
  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.roomCode); if (!room) return;
    room.players.delete(socket.id); room.teams.forEach(t => { t.players = t.players.filter(id => id !== socket.id); });
    if (room.hostId === socket.id) { const first = room.players.keys().next(); if (!first.done) room.hostId = first.value; else { stopTimer(room); rooms.delete(room.code); return; } }
    if (room.status === 'playing' && !room.teams.some(t => t.players.length >= 2)) clearTurn(room);
    broadcast(room);
  });
  socket.on('room:leave', cb => ack(cb, () => { socket.disconnect(true); return {}; }));
});
const port = Number(process.env.PORT || 3001);
server.listen(port, () => console.log(`Game server listening on http://localhost:${port}`));
