import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import './styles.css';
import { CATEGORY_ENGLISH, translateUi } from './i18n.js';

const pageHost = window.location.hostname;
const apiHost = pageHost.includes(':') && !pageHost.startsWith('[') ? `[${pageHost}]` : pageHost;
const API = import.meta.env.VITE_API_URL || `${window.location.protocol}//${apiHost}:3001`;
const socket = io(API, { autoConnect: false });
const ICONS = ['✳', '◒', '◆', '✿', '⬡', '◈', '✦', '◉'];
const SESSION_KEY = 'zanka-session';
const call = (event, data = {}) => new Promise(resolve => {
  const timeout = setTimeout(() => resolve({ ok: false, error: 'The game server did not respond.' }), 8000);
  socket.emit(event, data, result => {
    clearTimeout(timeout);
    resolve(result);
  });
});

function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('zanka-theme') || 'dark');
  const [language, setLanguage] = useState(() => localStorage.getItem('zanka-language') || 'en');
  const [view, setView] = useState('home'); const [username, setUsername] = useState(''); const [code, setCode] = useState('');
  const [playerId, setPlayerId] = useState(null);
  const [room, setRoom] = useState(null); const [categories, setCategories] = useState([]); const [selected, setSelected] = useState([]);
  const [timer, setTimer] = useState(60); const [teamCount, setTeamCount] = useState(2); const [randomized, setRandomized] = useState(false);
  const [answers, setAnswers] = useState(''); const [awards, setAwards] = useState({}); const [matchedGuesses, setMatchedGuesses] = useState({}); const [remaining, setRemaining] = useState(60);
  const [notice, setNotice] = useState(''); const [saving, setSaving] = useState(false); const [draft, setDraft] = useState([]);
  const [serverOffset, setServerOffset] = useState(0);
  const manualEntry = useRef(false);
  const guessQueueRef = useRef(Promise.resolve());
  const isHost = room?.hostId === playerId;
  const tx = text => translateUi(text, language);
  const categoryLabel = name => language === 'en' ? (CATEGORY_ENGLISH[name] || name) : name;
  const teamLabel = name => language === 'darija' && /^Team \d+$/.test(name) ? name.replace('Team ', 'Fer9a ') : name;
  const myTeam = useMemo(() => room?.teams.find(t => t.players.includes(playerId)), [room, playerId]);
  const maxTeamCount = room ? Math.max(2, Math.min(6, Math.floor(room.players.length / 2))) : 2;
  const updateRoom = nextRoom => {
    if (Number.isFinite(nextRoom?.serverNow)) setServerOffset(nextRoom.serverNow - Date.now());
    setRoom(nextRoom);
  };
  useEffect(() => { document.documentElement.dataset.theme = theme; document.documentElement.style.colorScheme = theme; localStorage.setItem('zanka-theme', theme); }, [theme]);
  useEffect(() => { localStorage.setItem('zanka-language', language); document.documentElement.lang = language === 'darija' ? 'ary-Latn' : 'en'; }, [language]);
  useEffect(() => { if (room) { setTeamCount(room.teamCount); setRandomized(room.randomized); } }, [room?.code, room?.teamCount, room?.randomized]);
  useEffect(() => { if (Number(teamCount) > maxTeamCount) setTeamCount(maxTeamCount); }, [maxTeamCount, teamCount]);
  useEffect(() => {
    const resumeSession = async () => {
      if (manualEntry.current) return;
      const saved = localStorage.getItem(SESSION_KEY);
      if (!saved) return;
      try {
        const session = JSON.parse(saved);
        const result = await call('room:resume', { resumeToken: session.resumeToken });
        if (!result?.ok) throw new Error(result?.error || 'That saved room session is no longer available.');
        setPlayerId(result.playerId);
        localStorage.setItem(SESSION_KEY, JSON.stringify({ roomCode: result.room.code, resumeToken: result.resumeToken }));
        updateRoom(result.room);
        setView('room');
      } catch (error) {
        localStorage.removeItem(SESSION_KEY);
        setPlayerId(null);
        setNotice(error.message || 'Could not restore your previous room.');
      }
    };
    const kicked = () => {
      localStorage.removeItem(SESSION_KEY);
      setPlayerId(null);
      setRoom(null);
      setView('home');
      setNotice('You were removed from the room.');
    };
    socket.on('room:update', updateRoom);
    socket.on('room:kicked', kicked);
    socket.on('connect', resumeSession);
    fetch(`${API}/api/categories`).then(r => r.json()).then(setCategories).catch(() => setNotice('Could not reach the game server.'));
    if (localStorage.getItem(SESSION_KEY)) socket.connect();
    return () => {
      socket.off('room:update', updateRoom);
      socket.off('room:kicked', kicked);
      socket.off('connect', resumeSession);
    };
  }, []);
  useEffect(() => { if (room && ['playing', 'review', 'sudden-death-review', 'between-turns', 'sudden-death-pending', 'finished'].includes(room.status)) setView('game'); }, [room?.status]);
  useEffect(() => { if (room?.needsPlayers) setView('room'); }, [room?.needsPlayers]);
  useEffect(() => { if (room?.deadline && room.status === 'playing') { const tick = () => setRemaining(Math.max(0, Math.ceil((room.deadline - (Date.now() + serverOffset)) / 1000))); tick(); const id = setInterval(tick, 200); return () => clearInterval(id); } }, [room?.deadline, room?.status, serverOffset]);
  useEffect(() => { setAnswers(''); }, [room?.deadline]);
  useEffect(() => {
    if (['review', 'sudden-death-review'].includes(room?.status)) {
      setMatchedGuesses(Object.fromEntries((room.words || []).map((word, index) => [index, (room.guesses || []).findIndex(guess => guess.normalize('NFKC').trim().toLowerCase() === word.normalize('NFKC').trim().toLowerCase())]).filter(([, guessIndex]) => guessIndex >= 0)));
      setAwards({});
    }
  }, [room?.status, room?.round, room?.currentTeamId]);
  const activeTeam = room?.teams.find(t => t.id === room.currentTeamId);
  const assignedTeam = playerId => room?.teams.find(t => t.players.includes(playerId));
  function queueGuesses(guesses) {
    if (!guesses.length) return guessQueueRef.current;
    guessQueueRef.current = guessQueueRef.current.then(async () => {
      const result = await call('game:guess', { guesses: guesses.join(',') });
      if (!result?.ok) setNotice(result?.error || 'Could not submit guesses.');
    });
    return guessQueueRef.current;
  }
  function updateGuessInput(event) {
    const parts = event.target.value.split(/[,\r\n]/);
    const hasDelimiter = /[,\r\n]/.test(event.target.value);
    const guesses = hasDelimiter ? parts.slice(0, -1).map(value => value.trim()).filter(Boolean) : [];
    setAnswers(parts[parts.length - 1]);
    if (guesses.length) queueGuesses(guesses);
  }
  async function leaveRoom() {
    let error = '';
    if (socket.connected) {
      const result = await call('room:leave');
      if (!result?.ok) {
        error = result?.error || 'The game server did not respond.';
        socket.disconnect();
      }
    } else socket.disconnect();
    localStorage.removeItem(SESSION_KEY);
    setPlayerId(null);
    setRoom(null);
    setAnswers('');
    setAwards({});
    setMatchedGuesses({});
    setView('home');
    setNotice(error);
  }
  async function enter(formEvent, socketEvent, payload, destination) {
    formEvent?.preventDefault(); setNotice('');
    manualEntry.current = true;
    if (!socket.connected) {
      socket.connect();
      try {
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => { socket.off('connect', onConnect); reject(new Error('Game server is not responding. Run npm run dev from the project folder.')); }, 8000);
          const onConnect = () => { clearTimeout(timeout); resolve(); };
          socket.once('connect', onConnect);
        });
      } catch (error) { manualEntry.current = false; setNotice(error.message); return; }
    }
    const result = await call(socketEvent, payload);
    manualEntry.current = false;
    if (!result?.ok) { setNotice(result?.error || 'Could not join the room.'); return; }
    setPlayerId(result.playerId);
    localStorage.setItem(SESSION_KEY, JSON.stringify({ roomCode: result.room.code, resumeToken: result.resumeToken }));
    updateRoom(result.room); setView(destination);
  }
  async function submitGuesses(event) {
    event.preventDefault();
    await guessQueueRef.current;
    if (answers.trim()) {
      const guessResult = await call('game:guess', { guesses: answers.trim() });
      if (!guessResult?.ok) { setNotice(guessResult?.error || 'Could not submit guesses.'); return; }
    }
    const result = await call('game:submit');
    if (!result?.ok) setNotice(result?.error || 'Could not submit guesses.');
    else setAnswers('');
  }
  async function configure() { const r = await call('room:configure', { teamCount: Number(teamCount), randomized }); if (!r.ok) setNotice(r.error); }
  async function start() { const r = await call('game:start', { categories: selected, timerSeconds: timer }); if (!r.ok) setNotice(r.error); else { updateRoom(r.room); setView('game'); } }
  async function saveAwards() { const r = await call('game:review', { awards: room.words.map((_, i) => Number(awards[i]) || 0), matchedGuesses: room.words.map((_, i) => matchedGuesses[i] == null ? -1 : Number(matchedGuesses[i])) }); if (!r.ok) setNotice(r.error); setAnswers(''); setAwards({}); setMatchedGuesses({}); }
  function newCategory() { setDraft(c => [...c, { name: '', words: [] }]); }
  async function saveCategories() { setSaving(true); try { const response = await fetch(`${API}/api/categories`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) }); const data = await response.json(); if (!response.ok) throw new Error(data.error); setCategories(data); setView(room ? 'room' : 'home'); setNotice('Word categories saved.'); } catch (e) { setNotice(e.message); } finally { setSaving(false); } }
  return <main className="shell">
    <header className="topbar"><button className="brand" onClick={() => room ? leaveRoom() : setView('home')}><span className="brand-icon">✳</span><span>Zanka</span></button><div className="top-right"><span className="local-badge"><i />{tx('made for the same room')}</span><div className="language-switch"><button className={language === 'en' ? 'selected' : ''} aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>English</button><button className={language === 'darija' ? 'selected' : ''} aria-pressed={language === 'darija'} onClick={() => setLanguage('darija')}>Darija</button></div><button className="theme-toggle" onClick={() => setTheme(t => t === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? tx('LIGHT MODE') : tx('DARK MODE')}</button>{room && <span className="team-pill">{tx('YOUR TEAM')} · {myTeam ? teamLabel(myTeam.name) : tx('Unassigned')}</span>}{room && <button className="room-pill" onClick={() => navigator.clipboard?.writeText(room.code)}>{tx('ROOM CODE')}&nbsp; {room.code} <span>↗</span></button>}{room && <button className="leave-room-button" onClick={leaveRoom}>{tx('Leave room')}</button>}</div></header>
    {notice && <button className="notice" onClick={() => setNotice('')}>{tx(notice)} <b>×</b></button>}
    {!room && view === 'home' && <section className="home-grid"><div className="hero"><div className="eyebrow"><span /> {tx('EVERYONE IN THE SAME ROOM')}</div><h1>{tx('One word.')}<br/><span>{tx('Very different')}</span><br/>{tx('explanations.')}</h1><p className="lead">{tx('Get your team to guess. Keep it moving. Try not to make it weird.')}</p><div className="play-card"><h2>{tx('Make yourself known')}</h2><p>{tx('Just a name for this game. No account, no fuss.')}</p><form onSubmit={e => enter(e, 'room:create', { username }, 'room')}><label className="label" htmlFor="username">{tx('Your name')}</label><input id="username" maxLength="24" placeholder={language === 'en' ? 'e.g. Sam' : 'matalan: Sam'} value={username} onChange={e => setUsername(e.target.value)} required/><button className="primary full" type="submit">{tx('Start a new game')} <span>↗</span></button></form><div className="or-line"><span/> {tx('OR JOIN A FRIEND')} <span/></div><form className="join-form" onSubmit={e => enter(e, 'room:join', { username, code: code.trim().toUpperCase() }, 'room')}><input aria-label={tx('ROOM CODE')} maxLength="6" placeholder={tx('ROOM CODE')} value={code} onChange={e => setCode(e.target.value.toUpperCase())} required/><button className="secondary" type="submit">{tx('Join room')}</button></form></div><div className="fineprint">{tx('NO LOGIN')} <span>·</span> {tx('NO VOICE CHAT')} <span>·</span> {tx('JUST YOU LOT')}</div></div><div className="scene"><div className="sun-wash"/><div className="room-caption"><div className="caption-mark">✳</div><div><strong>{tx("Better when everyone's here.")}</strong><p>{tx('Pass the phone. Keep your friends.')}</p></div></div><div className="table"><div className="table-top"/><div className="table-leg one"/><div className="table-leg two"/><div className="table-object cards"><span>F7AL</span><b>3esfour</b><i>04 / 05</i></div><div className="table-object cup">◡<i>☕</i></div></div><div className="chair chair-a"/><div className="chair chair-b"/><div className="plant"><div className="plant-pot"/><i>❧</i></div><div className="floor-note">{tx('THE CLUE GIVER')}<br/><b>{tx('CANNOT SAY IT.')}</b></div><div className="scene-number">{tx('FIG. 01 — LOCAL LEGENDS')}</div></div><div className="bottom-strip"><span>{tx('FIVE WORDS PER TURN')}</span><span>{tx('UP TO 10 POINTS')}</span><span>{tx('FIRST TO 20 WINS')}</span></div></section>}
    {view === 'admin' && <section className="panel admin-panel">
      <button className="back-link" onClick={() => setView(room ? 'room' : 'home')}>{tx('Back')}</button>
      <div className="eyebrow"><span/> {tx('THE WORD CABINET')}</div>
      <h1 className="section-title">{tx('Manage categories')}</h1>
      <p className="muted">{tx('Categories and words are saved to the shared JSON file.')}</p>
      <div className="category-list">{draft.map((cat, i) => <article className="category-edit" key={i}>
        <div className="edit-heading"><input className="category-name" placeholder={tx('Category name')} value={cat.name} onChange={e => setDraft(d => d.map((x, n) => n === i ? {...x, name: e.target.value} : x))}/><button className="text-button danger" onClick={() => setDraft(d => d.filter((_, n) => n !== i))}>{tx('Remove')}</button></div>
        <textarea placeholder={tx('One word per line')} value={cat.words.join('\n')} onChange={e => setDraft(d => d.map((x, n) => n === i ? {...x, words: e.target.value.split('\n')} : x))}/>
      </article>)}</div>
      <div className="admin-actions"><button className="secondary" onClick={newCategory}>{tx('+ Add a category')}</button><button className="primary" disabled={saving} onClick={saveCategories}>{saving ? tx('Saving…') : tx('Save categories ↗')}</button></div>
    </section>}
    {room && view === 'room' && <section className="panel room-panel">
      <div className="room-head"><div><div className="eyebrow"><span/> {tx('ROOM CODE')} {room.code} <span className="live-tag">{tx('LIVE')}</span></div><h1 className="section-title">{tx('The living room')}</h1><p className="muted">{tx('Everyone here? Pick your sides and get ready.')}</p></div><div className="player-count"><span className="count-icon">?</span><b>{room.players.length}</b><span>{tx('HERE')}</span></div></div>
      {room.needsPlayers && <p className="setup-alert">{tx('A team lost players and the game returned to setup. Assign teams again before restarting.')}</p>}
      <div className="roster-heading"><h2>{tx('In the room')} <span>{room.players.length}</span></h2><span className="quiet-label">{isHost ? tx('YOU’RE HOSTING') : `${tx('HOST')} · ${room.players.find(p => p.id === room.hostId)?.username || tx('PLAYER')}`}</span></div>
      {isHost && <div className="team-settings"><label>{tx('NUMBER OF TEAMS')} <select value={teamCount} onChange={e => setTeamCount(e.target.value)}>{Array.from({length: maxTeamCount - 1}, (_,i) => <option key={i} value={i + 2}>{i + 2} {language === 'en' ? 'teams' : 'fer9at'}</option>)}</select></label><button className={`toggle ${randomized ? 'on' : ''}`} onClick={() => setRandomized(v => !v)}><span/> {tx('RANDOMIZE TEAMS')}</button><button className="secondary small" onClick={configure}>{tx('Update teams')}</button></div>}
      {isHost && <section className="lobby-options"><div className="option-head"><div><h2>{tx('Make it your game')}</h2><p>{tx('Choose what comes up and how long you have.')}</p></div><label className="timer-choice">{tx('TIMER')} <select value={timer} onChange={e => setTimer(Number(e.target.value))}>{[15,30,45,60,75,90,120,150,180].map(s => <option key={s} value={s}>{s} {tx('seconds')}</option>)}</select></label></div><div className="category-choices">{categories.map((category,i) => <label key={category.name} className={`category-choice ${selected.includes(category.name)?'chosen':''}`}><input type="checkbox" checked={selected.includes(category.name)} onChange={e => setSelected(v => e.target.checked ? [...v,category.name] : v.filter(x => x !== category.name))}/><span className={`team-dot color-${i%4}`}>{ICONS[i%ICONS.length]}</span><b>{categoryLabel(category.name)}</b><small>{category.words.length} {tx('WORDS')}</small></label>)}</div></section>}
      <div className="team-grid">{Array.from({length: Math.max(room.teams.length, Math.min(6, Number(teamCount) || 2))}, (_, i) => room.teams[i] || { id: `team-${i+1}`, name: `Team ${i+1}`, players: [] }).map((team,i) => <article className="team-card" key={team.id}><div className="team-card-head"><span className={`team-dot color-${i % 4}`}>{ICONS[i % ICONS.length]}</span><input className="team-name" value={teamLabel(team.name)} readOnly={!isHost} onChange={() => {}}/><span className="team-size">{team.players.length} {tx(team.players.length === 1 ? 'PLAYER' : 'PLAYERS')}</span></div><div className="player-list">{team.players.map(id => { const player = room.players.find(x => x.id === id); return player && <div className={`player-row ${player.connected ? '' : 'offline'}`} key={id}><span className={`avatar color-${i % 4}`}>{player.username.slice(0,1).toUpperCase()}</span><span>{player.username}{id === room.hostId && <small> {tx('HOST')}</small>}{id === playerId && <small> {tx('YOU')}</small>}{!player.connected && <small> {tx('OFFLINE')}</small>}</span>{isHost && id !== room.hostId && <button className="icon-button" aria-label={`${tx('Remove')} ${player.username}`} onClick={async () => { const r = await call('room:kick', {playerId:id}); if (!r.ok) setNotice(r.error); }}>x</button>}</div>})}{isHost && <select className="assign-player" value="" onChange={async e => { const r = await call('room:assign', {playerId:e.target.value,teamId:team.id}); if (!r.ok) setNotice(r.error); }}><option value="">{tx('+ Add a player')}</option>{room.players.filter(player => !assignedTeam(player.id)).map(player => <option key={player.id} value={player.id}>{player.username}</option>)}</select>}</div></article>)}</div>
      <div className="lobby-bottom"><div className="join-share"><span>✳</span><div><b>{tx('ROOM CODE')}</b><strong>{room.code}</strong></div><button className="text-button" onClick={() => navigator.clipboard?.writeText(room.code)}>{tx('Copy ↗')}</button></div>{isHost ? <button className="primary start-button" onClick={start}>{tx('Everyone’s in — start game')} <span>?</span></button> : <div className="waiting"><i/> {tx('Waiting for the host to start')}</div>}</div>
      <div className="room-footer"><button className="text-button" onClick={() => { setDraft(categories); setView('admin'); }}>{tx('Word admin ↗')}</button><span>{tx('FOUR PLAYERS MINIMUM · TWO PER TEAM')}</span></div>
    </section>}
    {room && view === 'game' && <section className="panel game-panel">
      <div className="game-top"><div className="eyebrow"><span/> {tx('ROUND')} {room.round} <span className="quiet-label">{room.categories.map(categoryLabel).join(' · ')}</span></div><div className={`timer ${remaining <= 10 ? 'urgent' : ''}`}>◷&nbsp; {remaining}s</div></div>
      <div className="scoreboard">{room.teams.map((team,i)=><div className={`score-chip ${team.id === room.currentTeamId ? 'active' : ''}`} key={team.id}><span className={`team-dot color-${i % 4}`}>{ICONS[i % ICONS.length]}</span><b>{teamLabel(team.name)}</b><strong>{room.scores[team.id] || 0}</strong></div>)}</div>
      {room.status === 'playing' && <div className="round-progress"><div className="progress-label">{tx('WORDS GUESSED')} <b>{room.solvedCount || 0}/5</b></div><div className="progress-track" role="progressbar" aria-label={tx('WORDS GUESSED')} aria-valuemin="0" aria-valuemax="5" aria-valuenow={room.solvedCount || 0}><span style={{width: `${Math.min(100, ((room.solvedCount || 0) / 5) * 100)}%`}}/></div></div>}
      {room.status === 'playing' && <div className="play-area"><div className="turn-label">{teamLabel(activeTeam?.name || '')} | {room.players.find(p => p.id === room.currentPlayerId)?.username} {tx('DESCRIBES')}</div>{room.currentPlayerId === playerId || myTeam?.id !== room.currentTeamId ? <div className="word-card"><div className="word-meta">{tx('FIVE WORDS PER TURN')}</div><div className="clue-list">{(room.words || []).map((target,i)=><div key={`${i}-${target}`} className={`clue-item ${room.solvedWords?.includes(target) ? 'solved' : ''}`}><span className="clue-number">{i + 1}</span><b>{target}</b>{room.solvedWords?.includes(target) && <span className="clue-check">{tx('GUESSED')}</span>}</div>)}</div></div> : <div className="guess-card"><div className="word-meta">{tx('YOUR TEAM IS UP')}</div><h2>{tx('Listen to the clues.')}</h2><p>{tx("Enter your team's guesses, separated by commas or new lines. The host will review them.")}</p><form onSubmit={submitGuesses}><textarea placeholder={tx('Word one, word two, word three...')} value={answers} onChange={updateGuessInput} disabled={room.guessSubmitted || room.solvedCount >= 5}/><button className="primary full" type="submit" disabled={room.guessSubmitted}>{room.guessSubmitted ? tx('Submitted — waiting for others') : tx('Submit guesses')}</button></form><div className="guess-progress-status">{tx('GUESSERS DONE')}: {room.guessersSubmitted}/{room.guessersTotal}</div></div>}{myTeam?.id === room.currentTeamId && room.guesses?.length > 0 && <div className="live-guesses"><div className="word-meta">{tx('LIVE GUESSES')}</div><p>{room.guesses.join(' · ')}</p></div>}</div>}
      {(room.status === 'review' || room.status === 'sudden-death-review') && (isHost ? <div className="play-area">
        <div className="turn-label">{teamLabel(activeTeam?.name || '')} | {tx('HOST SCORES THIS TURN')}</div>
        <h2 className="review-heading">{tx('How many points for each word?')}</h2>
        <p className="submitted-answers"><b>{tx('GUESS')}:</b> {(room.guesses || []).join(', ') || tx('NO ANSWER')}</p>
        <div className="award-list">{room.words.map((word,index) => {
          const exactIndex = (room.guesses || []).findIndex(guess => guess.normalize('NFKC').trim().toLowerCase() === word.normalize('NFKC').trim().toLowerCase());
          const guessIndex = exactIndex >= 0 ? exactIndex : Number(matchedGuesses[index] ?? -1);
          const exact = exactIndex >= 0;
          const selectedGuess = guessIndex >= 0 ? room.guesses?.[guessIndex] : '';
          return <div className="award-row" key={`${index}-${word}`}>
            <span className="award-word">{word}<small className="guess-submitted">{tx('GUESS')}: {selectedGuess || tx('NO ANSWER')}</small></span>
            <div className="award-buttons">
              <select aria-label={`${tx('MATCHED ANSWER')} ${word}`} value={guessIndex >= 0 ? guessIndex : ''} disabled={exact} onChange={event => setMatchedGuesses(previous => ({...previous,[index]:event.target.value === '' ? -1 : Number(event.target.value)}))}>
                <option value="">{tx('NO ANSWER')}</option>
                {(room.guesses || []).map((guess,guessNumber) => <option key={`${guessNumber}-${guess}`} value={guessNumber} disabled={Object.entries(matchedGuesses).some(([otherIndex,otherGuess]) => Number(otherIndex) !== index && Number(otherGuess) === guessNumber)}>{guess}</option>)}
              </select>
              {[0,1,2].map(point => <button disabled={exact || guessIndex < 0 && point > 0} className={Number(awards[index] ?? (exact ? 2 : 0)) === point ? 'selected' : ''} key={point} onClick={() => setAwards(previous => ({...previous,[index]:point}))}>{point === 0 ? tx('NO ANSWER') : `+${point}`}</button>)}
            </div>
          </div>;
        })}</div>
        <button className="primary full" onClick={saveAwards}>{tx('Confirm score')}</button>
      </div> : <div className="waiting-screen"><h2>{tx('Round complete')}</h2><p>{tx('The host is reviewing the submitted answers.')}</p></div>)}
      {(room.status === 'between-turns' || room.status === 'sudden-death-pending') && <div className="waiting-screen"><span className="word-meta">{tx('ROUND')} {room.round}</span><h2>{room.suddenDeath ? tx('Sudden death.') : `${teamLabel(activeTeam?.name || '')} ${tx('is up next.')}`}</h2><p>{room.suddenDeath ? tx('The tied teams play one full turn each. Highest score wins.') : tx('Pass the phone to the next describer when everyone is ready.')}</p>{isHost && <button className="primary" onClick={async () => {const r=await call('game:next'); if(!r.ok)setNotice(r.error);}}>{tx('Ready for the next turn ↗')}</button>}</div>}
      {room.status === 'finished' && <div className="waiting-screen winner-screen"><span className="word-meta">{tx('THAT’S A WRAP')}</span><h1>{teamLabel(room.teams.find(t=>t.id===room.winningTeam)?.name || tx('Your team'))} {tx('wins! 🎉')}</h1><p>{tx('Final score:')} {room.teams.map(team=>`${teamLabel(team.name)} ${room.scores[team.id] || 0}`).join(' · ')}</p><button className="secondary" onClick={leaveRoom}>{tx('Back to the start')}</button></div>}
      <div className="score-note">{tx('A correct guess is worth 2')} · {tx('The host may give 1 for a close spelling')} · {tx('First team past 20 wins')}</div>
    </section>}
    {room && view === 'room' && <button className="view-game" onClick={()=>setView('game')}>{tx('Open game view ↗')}</button>}{room && view === 'game' && room.status === 'lobby' && <button className="view-game" onClick={()=>setView('room')}>{tx('← Back to teams')}</button>}
    <footer className="site-footer"><span>ZANKA <i>✳</i></span><span>{tx('A LITTLE LESS SCROLLING. A LITTLE MORE YELLING.')}</span><button onClick={() => {setDraft(categories);setView('admin');}}>ADMIN ↗</button></footer>
  </main>;
}

createRoot(document.getElementById('root')).render(<App/>);
