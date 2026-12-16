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

Open `http://localhost:5173` for the game. For phones on the same Wi-Fi, open the computer's LAN address on port `5173`; set `CLIENT_ORIGIN` on the backend to the frontend's reachable origin when necessary. The backend runs on port `3001`; opening it directly redirects to the frontend during local play. For hosted play, deploy the frontend and backend with a reachable WebSocket connection and configure `VITE_API_URL` to the backend URL and `CLIENT_ORIGIN` to the frontend origin.

## Play

Create or join a room using a temporary name and code. The host configures two or more teams, assigns players (at least two players per team), and can randomize assignments. Select one or more categories, set a 15–180 second timer (60 by default), and start. The describer rotates within each team. Each turn has five words and the team can score up to 10 points. A correct spelling earns two points automatically from the submitted guesses; the host reviews and can give zero, one, or two points per word. The first solo team to 20 or more wins. A tie after all teams have played into the target score triggers sudden death between tied teams. Each tied team gets a further turn; the highest score wins, and equal scores repeat sudden death.

## Words and administration

Use **Admin** to edit categories. The starter categories and words are Moroccan Darija written in Latin characters and Arabizi numbers. Darija Latin spelling varies and has no single official standard, so this starter list picks one spelling for each word to match the game's exact spelling check. Categories are stored in `backend/data/categories.json`; the admin API is intentionally open as requested. The describer sees all five words on their device. Guessers keep one answer box open for the whole turn and separate answers with commas or new lines; they see a live count of exact matches, while the answer words stay hidden from them. Once time is up, the host reviews each guess and awards zero, one, or two points.

## Initial foundation notes

- Room and player state currently lives in server memory, so a restart clears active games.
- Players on a local network can play across browsers; production hosting needs a public backend that allows WebSocket traffic and a configured frontend origin.
- Admin controls are open. Deploy the admin API only where that is acceptable.
- Temporary session names are not checked for duplicates.
