// Steady traffic into checkout so metrics and logs have something to show.
const TARGET = process.env.TARGET ?? "http://127.0.0.1:5001";
const RPS = Number(process.env.RPS ?? 8);
setInterval(() => {
  fetch(`${TARGET}/api/work`).catch(() => undefined);
}, 1000 / RPS);
console.log(`loadgen: ${RPS} rps -> ${TARGET}/api/work`);
