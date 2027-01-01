# Three Wide

Stock car racing in the browser. Race on one screen with up to 4 controllers, or online with friends on PC and phone.

## What's in here

- `public/index.html`: the start page, where you choose Classic or 3D
- `public/classic/index.html`: the whole Classic game
- `public/3d/`: the finished 3D game (made by its own project, so don't edit it here)
- `server.js`: the online server (serves the games and links players in a room)
- `package.json`, `render.yaml`: settings so Render knows how to run it

## Put it online (one time)

1. **GitHub:** create a free account at github.com. Click **+** (top right) > **New repository**, name it `three-wide`, leave it Public, click **Create repository**.
2. On the new repository page, click **uploading an existing file**. Drag in everything from this folder: `server.js`, `package.json`, `render.yaml`, `README.md` and the whole `public` folder. Click **Commit changes**.
3. **Render:** go to render.com and sign up with **GitHub** (the easiest option). Allow Render to see your `three-wide` repository.
4. In Render, click **New +** > **Web Service** and pick `three-wide`. Check these settings:
   - Runtime / Language: **Node**
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance type: **Free**
5. Click **Create Web Service**. After a few minutes you get a link like `https://three-wide-xxxx.onrender.com`. That's your game.

## Play online

1. One person opens the link and clicks **Create race**. A 4-letter code appears.
2. Friends open the same link (PC or phone), type the code and click **Join race**. Or send them the link shown under the code.
3. The host picks the track and settings, then presses **Start online race**.

The free server sleeps after about 15 minutes with nobody playing. The first visit after that takes 30 to 60 seconds to load.

## Updating the game later

For Classic: in GitHub, open the `public/classic` folder, click **Add file** > **Upload files**, drop in the new `index.html` and commit. Don't put it in `public` itself, because that is the start page now. Render updates the site by itself in a couple of minutes.
