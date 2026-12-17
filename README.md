# Zanka

A Moroccan-inspired, browser based team word game for friends in the same room. The interface opens in dark mode, has a light mode switch, and lets players choose English or Latin-script Darija in the header. Players join with a temporary name and six digit room code; the host joins as a player, sets up the teams and chooses the words and timer.

## Start locally

Install [Node.js](https://nodejs.org/) (20 or newer), then run:

```sh
npm install
npm install --prefix backend
npm install --prefix frontend
npm run dev
```

Open `http://localhost:5173` on the computer running the game. For phones on the same Wi-Fi, open that computer's LAN address on port `5173`; the app uses the same hostname for the game server on port `3001`. Allow both ports through the computer's firewall. For hosted play, configure `VITE_API_URL` to the reachable backend URL and `CLIENT_ORIGIN` to the frontend origin or comma-separated allowed origins.

## Deploy the frontend on Vercel

Import the repository into Vercel and set the project **Root Directory** to `frontend`. The included `frontend/vercel.json` configures `npm ci`, `npm run build`, and `dist` as the output directory. In the Vercel project's environment variables, set `VITE_API_URL` to your backend's public HTTPS origin, such as `https://zanka-api.onrender.com`, for Production (and Preview if needed). Redeploy after changing environment variables because Vite embeds them at build time.

The backend is a separate, long-running Express and Socket.IO server. Deploy `backend` to a Node web-service host that supports Socket.IO/WebSockets, then set its `CLIENT_ORIGIN` to the exact Vercel site origin, such as `https://zanka.vercel.app`. Add exact preview origins too if you want Vercel preview deployments to connect. Although Vercel Functions support WebSockets, this backend uses a standalone listener and in-memory room state; deploying it as a Vercel Function as-is will not work reliably. A server restart clears active rooms.

Before making the site public, protect or disable the unauthenticated category-admin API (`PUT /api/categories`); it can modify the backend's category file.

## Play

Create or join a room using a temporary name and code. Use **Leave room** in the header or the Zanka logo to return to the home screen and leave the room. The host can set up two to six teams; each team needs at least two players, and every player—including the host—must be assigned to exactly one team before starting. Teams may have different sizes. Select categories with at least five unique words, set a 15 to 180 second timer (60 by default), and start. Teams take turns in order, and each team rotates its describer independently after every team has taken a turn.

Each turn has five words and a team can score up to 10 points. The describer and opposing teams see the words and live solved status. Every other player on the active team gets an independent guess box; the backend accepts guesses only from those teammates, checks exact answers, and broadcasts each solved word once. Typing a comma or newline sends that completed guess immediately, so active teammates see the live guesses and solved progress without refreshing. When ready, each guesser selects **Submit guesses**; the turn moves straight to host review once all connected guessers on the active team have submitted. The player's team is shown in the page header. Exact answers earn two points automatically. During review, the host matches misspelled answers to words and can award zero, one, or two points; an unmatched word cannot score. The first team to reach 20 or more wins after every team has taken its turn. A tie triggers sudden death between tied teams. Each tied team gets another turn; the higher score wins, and equal scores repeat sudden death.

## Words and administration

Use **Admin** to edit categories. The starter categories and words are Moroccan Darija written in Latin characters and Arabizi numbers. Darija Latin spelling varies and has no single official standard, so this starter list picks one spelling for each word to match the game's exact spelling check. Categories are stored in `backend/data/categories.json`; the admin API is intentionally open as requested. Players can refresh or reconnect to restore their room and live timer while the server is running. Disconnected players remain in the room for 30 seconds so they can reconnect.

## Tests

Run `npm test` from the project folder. Tests cover team counts, assignment validation, uneven describer rotation, scoring, regular-match completion, sudden death, live guess permissions and synchronization, timer expiry, and reconnecting a host during a turn.

## Initial foundation notes

- Room, player, and reconnect-token state currently lives in server memory, so a server restart clears active games and sessions.
- Players on a local network can play across browsers; production hosting needs a public backend that allows WebSocket traffic and a configured frontend origin.
- Admin controls are open. Deploy the admin API only where that is acceptable.
- Temporary session names are not checked for duplicates.
