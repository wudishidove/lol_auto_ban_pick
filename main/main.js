const {app, BrowserWindow, ipcMain, Menu, Tray, shell, nativeTheme, protocol, net: electronNet} = require('electron')
const path = require('path');
const fs = require('fs');
const RiotWSProtocol = require('./lcu-ws.js');
require('./hide-child-console'); // 要在 league-connect 之前載入
const LeagueClient = require('league-connect');
const isDev = require('electron-is-dev');
const logger = require('./logger');

// 免安裝版：快取、IndexedDB 等一律放在程式資料夾的 data 裡，不寫到 %APPDATA%
// 要在任何 app.getPath('userData') 之前設定(electron-store 會呼叫)，否則預設資料夾還是會被建出來
// 也要在 requestSingleInstanceLock 之前，鎖檔放在 userData 裡
const userDataDir = isDev ? path.join(__dirname, '../data') : path.join(path.dirname(process.execPath), 'data');
try {
  fs.mkdirSync(userDataDir, {recursive: true});
  app.setPath('userData', userDataDir);
} catch (error) {
  logger.error(`use portable userData failed: ${error.message}`);
}

const {initUpdater} = require('./updater');
const Store = require('electron-store');
const config = {name: 'app-config', fileExtension: 'json', cwd: path.dirname(__dirname)}
const store = new Store(config);
const express = require('express');
const proxy = require('express-http-proxy');
const net = require('net');

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
app.commandLine.appendSwitch('ignore-certificate-errors')
app.commandLine.appendSwitch('allow-insecure-localhost', 'true');
app.commandLine.appendSwitch('disable-features', 'WidgetLayering');

// 頁面用固定的 lolapp://app 載入，IndexedDB 才不會因為每次 port 不同而換一個新的
const APP_SCHEME = 'lolapp';
protocol.registerSchemesAsPrivileged([
  {scheme: APP_SCHEME, privileges: {standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true}},
]);

global.auth = {};
let mainWinId = null
let win = undefined
let tray = undefined
let isClosing = false;
global.timers = {
  authInterval: [],
  cancelInterval: []
};
global.setConfigTimer = null

const gotSingleInstanceLock = app.requestSingleInstanceLock();
logger.info(`version: ${app.getVersion()}`)
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    if (isClosing) {
      app.relaunch()
      app.exit();
    } else if (win) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  });
  const server = express();
  // proxy
  server.use('/lol', (req, res, next) => {
    const targetPort = req.headers['x-target-port'] || '0';
    const proxyUrl = `https://127.0.0.1:${targetPort}`;

    return proxy(proxyUrl, {
      proxyReqOptDecorator: function (proxyReqOpts, srcReq) {
        proxyReqOpts.headers['Host'] = `127.0.0.1:${targetPort}`;
        return proxyReqOpts;
      },
      userResDecorator: function (proxyRes, proxyResData, userReq, userRes) {
        const exchange = `[${userReq.method}] [${proxyRes.statusCode}] ${userReq.path} -> ${proxyRes.connection.remoteAddress}`;
        logger.info(exchange)
        return proxyResData;
      },
      proxyReqPathResolver: function (req) {
        // 路徑重寫
        const resolvedPath = req.originalUrl.replace('/lol/', '/');
        logger.info(`解析後的路徑: ${resolvedPath}`)
        return resolvedPath;
      }
    })(req, res, next);
  });

  function findFreePort(start, range, maxAttempts, attemptLogs = []) {
    return new Promise((resolve, reject) => {
      if (attemptLogs.length >= maxAttempts) {
        logger.info(`嘗試以下端口均失敗: ${attemptLogs.join(', ')}`)
        reject(new Error('找不到可用的端口'));
        return;
      }

      let currentPort = start + Math.floor(Math.random() * range);
      const server = net.createServer();

      server.listen(currentPort, () => {
        server.once('close', () => {
          resolve(currentPort);
        });
        server.close();
      });

      server.on('error', () => {
        attemptLogs.push(currentPort);
        resolve(findFreePort(start, range, maxAttempts, attemptLogs));
      });
    });
  }

  app.whenReady().then(() => {
    findFreePort(10000, 5000, 10).then((freePort) => {
      server.use(express.static(path.join(__dirname, '../build')));
      server.listen(freePort, () => {
        logger.info(`Server running on http://localhost:${freePort}`)
      });
      // lolapp:// 的請求全部轉給本地 server
      protocol.handle(APP_SCHEME, (request) => {
        const {pathname, search} = new URL(request.url);
        const hasBody = !['GET', 'HEAD'].includes(request.method);
        return electronNet.fetch(`http://127.0.0.1:${freePort}${pathname}${search}`, {
          method: request.method,
          headers: request.headers,
          ...(hasBody ? {body: request.body, duplex: 'half'} : {}),
        });
      });

      initTray();
      initTheme()
      createWindow(freePort);
      initLolListener()

    }).catch((error) => {
      logger.error(error.message)
      app.quit(); // 找不到可用端口，關閉程式
    });
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}

function initTheme() {
  const config = store.get('config');
  if (config && typeof config.isDarkMode !== 'undefined') {
    nativeTheme.themeSource = config.isDarkMode ? 'dark' : 'light';
    return;
  }
  if (nativeTheme.shouldUseDarkColors) {
    nativeTheme.themeSource = 'dark'
  } else {
    nativeTheme.themeSource = 'light'
  }
}

/**
 * 發送配置，並在配置未收到回應時進行重試
 * @param {number} maxRetries - 最大重試次數
 * @param {number} retryInterval - 每次重試的間隔時間，單位為毫秒
 */
function sendConfigTimer(maxRetries, retryInterval) {
  let retries = 0;
  // 發送配置的函數
  const sendConfig = () => {
    retries++;
    logger.info(`sendConfigTimer retries:${retries}`)
    win.webContents.send('set-config', store.get('config'));
    // 如果超過最大重試次數，則停止重試
    if (retries >= maxRetries) {
      logger.info('Max retries reached, giving up on sending config.');
      clearTimeout(global.setConfigTimer);  // 清除定時器，確保不再重試
      return;
    }
    // 每隔一段時間重試發送配置
    global.setConfigTimer = setTimeout(sendConfig, retryInterval);
  };
  // 開始發送配置
  sendConfig();
}

//創建主視窗
function createWindow(freePort) {
  win = new BrowserWindow({
    width: 800,
    height: 600,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webSecurity: false
    },
  })
  win.setIcon(path.join(__dirname, '../resources/icon.ico'))
  win.on('close', (event) => {
    event.preventDefault()
    win.hide();
  });
  const url = isDev
    ? 'http://localhost:8080'
    : `${APP_SCHEME}://app/`;

  win.loadURL(url)
  mainWinId = win.id
  if (!isDev) Menu.setApplicationMenu(null)
  win.webContents.once('dom-ready', () => {
    logger.info(`mainWindow finished loading auth:${global.auth} ${Object.keys(global.auth).length > 0}`);
    if (Object.keys(global.auth).length > 0) {
      // 每一秒發一送auth訊息
      let authInterval = setInterval(() => {
        logger.info('Resending auth message');
        win.webContents.send('auth', global.auth);
      }, 1000);

      // 1分鐘後自動取消auth定時器
      let cancelInterval = setTimeout(() => {
        logger.info('Automatically canceling auth message resend after 1 minute');
        global.timers.authInterval.forEach(s => clearInterval(s))
      }, 60 * 1000);
      global.timers.authInterval.push(authInterval)
      global.timers.cancelInterval.push(cancelInterval)
    }
    //send config
    sendConfigTimer(150, 200)
  });
}

async function initLolListener() {
const LOL_POLL_INTERVAL_MS = 5000;

  logger.info('[initLolListener] 開始檢測 LOL 是否執行...')
  const credentials = await LeagueClient.authenticate({
  // 找不到用戶端時，每次輪詢都會開 1~2 個 PowerShell，遊戲中用戶端會被關掉，所以間隔不要太短
    awaitConnection: true,
    pollInterval: LOL_POLL_INTERVAL_MS,
  });
  logger.info('[initLolListener] credentials:', JSON.stringify(credentials, null, 2))

  const client = new LeagueClient.LeagueClient(credentials, {
    pollInterval: LOL_POLL_INTERVAL_MS,
  });

  client.on('connect', async (newCredentials) => {
    logger.info('[LeagueClient] connect 事件觸發 → LOL 執行中:', JSON.stringify(newCredentials, null, 2))

    let data =
      {
        protocol: 'https',
        address: '127.0.0.1',
        port: newCredentials.port,
        username: 'riot',
        password: newCredentials.password
      }
    global.auth = data
    BrowserWindow.fromId(mainWinId).webContents.send('lol-connect', '');
    BrowserWindow.fromId(mainWinId).webContents.send('auth', data);
    try {
      connectWithRetry(`wss://${data.username}:${data.password}@${data.address}:${data.port}/`, 10);
    } catch (error) {
      logger.error(`Caught error: ${error}`)
    }
  });

  client.on('disconnect', () => {
    logger.info('[LeagueClient] disconnect 事件觸發 → LOL 已關閉')
    BrowserWindow.fromId(mainWinId).webContents.send('lol-disconnect', '');
  });
  // 手動觸發一次,如果LOL執行中，league-connect套件不會觸發，要等到重開LOL才會觸發
  client.emit('connect', credentials);
  client.start();
  logger.info('[initLolListener] client.start() 已執行')
}

const connectWithRetry = (url, retriesLeft) => {
  logger.info(`Attempting to connect to ${url}. Retries left: ${retriesLeft}`)
  const ws = new RiotWSProtocol(url);
  ws.on('error', error => {
    logger.error(`Error: ${error}`)
    if (retriesLeft === 0) {
      logger.error('No more retries left. Exiting...')
      return;
    }
    setTimeout(() => {
      logger.error('Retrying: ', retriesLeft)
      connectWithRetry(url, retriesLeft - 1);
    }, 2000);
  });
  ws.on('open', () => {
    logger.info(`Connected to ${url}`)
    retriesLeft = 0;
    ws.subscribe('OnJsonApiEvent', handleOnLoginSession);
    ws.subscribe('OnJsonApiEvent_lol-gameflow_v1_gameflow-phase', handleOnGameflowPhase);
  });
  ws.on('close', () => {
    logger.info(`Connection to ${url} closed`)
    if (retriesLeft === 0) {
      BrowserWindow.fromId(mainWinId).webContents.send('lol-disconnect', '');
    }
  })
};

function handleOnLoginSession(payload) {
  // logger.info(payload);
  if (payload.eventType === 'Create' && payload.uri === '/lol-champ-select/v1/all-grid-champions') {
    BrowserWindow.fromId(mainWinId).webContents.send('auth', global.auth);
  }

  if (payload.uri.includes('/lol-champ-select/v1/summoners/') && payload.data.championId !== 0) {
    logger.info("champ-select/summoners", JSON.stringify(payload, null, 2))
    BrowserWindow.fromId(mainWinId).webContents.send('champ-select-summoners', payload.data);
  }

  if (payload.uri === '/lol-champ-select/v1/session' && payload.eventType !== 'Delete') {
    logger.info("champ-select/session ", JSON.stringify(payload, null, 2))
    BrowserWindow.fromId(mainWinId).webContents.send('champ-select-session', payload.data);
  }

  // 用戶端會在選角最後幾秒把推薦符文寫進暫時頁，蓋掉本程式套用的符文，要讓 react 知道才能套回去
  if (payload.uri === '/lol-perks/v1/currentpage' && payload.eventType === 'Update' && payload.data) {
    BrowserWindow.fromId(mainWinId).webContents.send('rune-current-page', payload.data);
  }

  if (payload.uri === '/lol-lobby/v2/comms/members' && payload.eventType !== 'Delete') {
    logger.info("lol-lobby/v2/comms/members ", JSON.stringify(payload, null, 2))
    BrowserWindow.fromId(mainWinId).webContents.send('lobby-comms-members', payload.data);
  }

}

function handleOnGameflowPhase(payload) {
  logger.info(JSON.stringify(payload, null, 2))
  const phase = payload.data;
  handleGamePhase(phase)
}

// 免安裝版直接透過既有的系統匣圖示發送 Windows 通知。
let lastDuoGameId;
ipcMain.on('notify-duos', (_, {gameId, title, content}) => {
  if (process.platform !== 'win32' || !tray || tray.isDestroyed()) return;
  if (!gameId || gameId === lastDuoGameId) return;
  tray.displayBalloon({title, content, iconType: 'info'});
  lastDuoGameId = gameId;
});

ipcMain.on('switch-native-theme', (_, message) => {
  if (['dark', 'light'].includes(message)) {
    nativeTheme.themeSource = message
  }
})

ipcMain.on('get-auth', (ev, data) => {
  ev.reply('auth', global.auth)
  logger.info("get-auth and reply ", global.auth)
})

ipcMain.on('kill-lol', async (ev, data) => {
  try {
    const tasklist = await import('tasklist');
    const taskkill = await import('taskkill');
    let process = await tasklist.tasklist()
    let lolprocess = process
      .filter(p => p.imageName.includes("League") || p.imageName.includes("RiotClient"))
      .map(p => ({pid: p.pid, imageName: p.imageName}));
    logger.info(lolprocess, lolprocess.length)
    if (lolprocess.length === 0) {
      ev.reply('kill-lol-ack', lolprocess)
      return
    }
    await taskkill.taskkill(lolprocess.map(p => p.pid), {force: true});
    ev.reply('kill-lol-ack', lolprocess)
  } catch (error) {
    ev.reply('kill-lol-ack', [])
    logger.error('Error importing tasklist:', error)
  }
})

ipcMain.handle('get-config', () => {
  return store.get('config');
});

ipcMain.on('set-config', (event, config) => {
  logger.info('Received [set-config] from react', config)
  store.set('config', config);
});

ipcMain.on('auth-ack', (event, arg) => {
  logger.info('Received [auth-ack] from react', arg)
  handleGamePhase(arg)
  global.timers.authInterval.forEach(s => clearInterval(s))
  global.timers.cancelInterval.forEach(s => clearTimeout(s))
});

ipcMain.on('renderer-log', (event, message) => {
  logger.info(`[renderer] ${message}`)
});

ipcMain.on('open-link', (event, url) => {
  logger.info('Received [open-link] from react', url)
  shell.openExternal(url);
});

ipcMain.on('always-on-top', (event, url) => {
  logger.info('Received [always-on-to] from react', url)
  if (win.isAlwaysOnTop()) {
    win.setAlwaysOnTop(false)
  } else {
    win.setAlwaysOnTop(true)
  }
});

ipcMain.on('init-set-config-ack', (event, data) => {
  logger.info('Received [init-set-config-ack] from react', data)
  if (global.setConfigTimer) {
    clearTimeout(global.setConfigTimer);
    global.setConfigTimer = null;
    logger.info('setConfigTimer attempt stopped.')
  }
  // 停止監聽這個事件
  ipcMain.removeListener('set-config-response', arguments.callee);
  win.show();
});

initUpdater(ipcMain, () => win, () => quitApp(1500));
require('./replayBuild').register(ipcMain, () => win, () => global.auth);

function handleGamePhase(phase) {
  const mainWindow = BrowserWindow.fromId(mainWinId).webContents;
  switch (phase) {
    case "None":
      logger.info("遊戲大廳");
      mainWindow.send("None", phase);
      break;
    case "Lobby":
      logger.info("已開房組隊");
      mainWindow.send("Lobby", phase);
      break;
    case "Matchmaking":
      logger.info("正在列隊中");
      mainWindow.send("Matchmaking", phase);
      break;
    case "ReadyCheck":
      logger.info("已排到對戰，等待接受");
      mainWindow.send("ReadyCheck", phase);
      break;
    case "ChampSelect":
      logger.info("選擇英雄中");
      mainWindow.send("ChampSelect", phase);
      break;
    case "GameStart":
      logger.info("遊戲開始");
      mainWindow.send("GameStart", phase);
      break;
    case "InProgress":
      logger.info("遊戲中");
      mainWindow.send("InProgress", phase);
      break;
    case "PreEndOfGame":
      logger.info("遊戲即將結束");
      mainWindow.send("PreEndOfGame", phase);
      break;
    case "EndOfGame":
      logger.info("遊戲結束");
      mainWindow.send("EndOfGame", phase);
      break;
    default:
      logger.info("未知遊戲階段", phase);
  }
}

function initTray() {
  tray = new Tray(path.join(__dirname, '../resources/icon.ico'))
  tray.on('click', function (event) {
    win.show()
    win.focus()

    // Show devtools when command clicked
    if (win.isVisible() && process.defaultApp && event.metaKey) {
      win.openDevTools({mode: 'detach'})
    }
  })
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open', type: 'normal', click: async () => {
        win.show()
        win.focus()
      }
    },
    {
      label: 'Exit', type: 'normal', click: async () => {
        // 等待react完成銷毀，儲存config，最久不超過8秒
        quitApp(8000)
      }
    }
  ])
  tray.setContextMenu(contextMenu)
}

function quitApp(delay) {
  win.webContents.send('get-config');
  tray.destroy()
  win.hide()
  isClosing = true
  setTimeout(() => {
    app.exit();
  }, delay);
}
