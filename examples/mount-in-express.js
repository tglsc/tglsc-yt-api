const express = require('express');
const createWatchRouter = require('../src/watchRouter');

const app = express();

app.use('/api/watch', createWatchRouter({ express }));

app.use('/custom-watch', createWatchRouter({
 express,
 authMiddleware: (req, _res, next) => {
  req.userId = req.headers['x-user-id'] || req.ip;
  next();
 }
}));

const port = Number(process.env.PORT) || 4000;
app.listen(port, () => {
 console.log(`Example host app listening on http://localhost:${port}/api/watch/feed`);
});
