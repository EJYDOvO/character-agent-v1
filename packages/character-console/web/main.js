import {start} from '/character/app.js';

start({document, fetch: window.fetch.bind(window), setInterval: window.setInterval.bind(window), clearInterval: window.clearInterval.bind(window)});
