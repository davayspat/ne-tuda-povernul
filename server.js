const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static("public"));
const rooms = new Map();
const SIZE = 9;
const code = () => Math.random().toString(36).slice(2,6).toUpperCase();

function makeBoard() {
  const b = Array.from({length:SIZE}, (_,y) => Array.from({length:SIZE}, (_,x) => ({
    wall:x===0||y===0||x===SIZE-1||y===SIZE-1||(x%2===0&&y%2===0&&Math.random()<0.72),
    item:null,trap:false
  })));
  [[1,1],[7,1],[1,7],[7,7],[4,4],[4,3],[3,4],[5,4],[4,5]].forEach(([x,y])=>b[y][x].wall=false);
  [[4,2],[2,4],[6,4],[4,6],[2,2],[6,6]].sort(()=>Math.random()-.5).slice(0,3).forEach(([x,y])=>b[y][x].item="artifact");
  return b;
}
function publicState(r,id) {
  const me=r.players.find(p=>p.id===id);
  return {code:r.code,phase:r.phase,round:r.round,current:r.current,
    board:r.board.map(row=>row.map(c=>({wall:c.wall,item:c.item,trap:c.trap}))),
    players:r.players.map(p=>({id:p.id,name:p.name,x:p.x,y:p.y,artifacts:p.artifacts,alive:p.alive})),
    me:me?{id:me.id,actions:me.actions,artifacts:me.artifacts}:null,log:r.log.slice(-8),winner:r.winner};
}
function emitRoom(r){r.players.forEach(p=>io.to(p.id).emit("state",publicState(r,p.id)));}
function say(r,m){r.log.push(m);if(r.log.length>30)r.log.shift();}
function start(r){
  r.phase="playing";r.round=1;r.current=0;r.board=makeBoard();
  const starts=[[1,1],[7,1],[1,7],[7,7],[4,1],[4,7]];
  r.players.forEach((p,i)=>{p.x=starts[i][0];p.y=starts[i][1];p.actions=2;p.artifacts=0;p.alive=true;});
  say(r,"Лабиринт пробудился. Найдите три артефакта и выход!");emitRoom(r);
}
function nextTurn(r){
  if(r.winner||!r.players.length)return;
  let tries=0;do{r.current=(r.current+1)%r.players.length;tries++;}while(!r.players[r.current].alive&&tries<r.players.length);
  if(r.current===0)r.round++;r.players[r.current].actions=2;
  if(r.round>12){const ranked=[...r.players].sort((a,b)=>b.artifacts-a.artifacts);r.winner=ranked[0].id;r.phase="ended";say(r,"Время вышло! Побеждает "+ranked[0].name+".");}
  emitRoom(r);
}
function currentPlayer(r,id){return r.players[r.current]&&r.players[r.current].id===id;}
function spend(p,n=1){p.actions-=n;}
function inside(x,y){return x>0&&y>0&&x<SIZE-1&&y<SIZE-1;}
function occupied(r,x,y,except){return r.players.some(p=>p.id!==except&&p.alive&&p.x===x&&p.y===y);}
function revealItem(r,p){
  const c=r.board[p.y][p.x];
  if(c.item==="artifact"){p.artifacts++;c.item=null;say(r,p.name+" нашёл древний артефакт!");}
  if(c.trap){c.trap=false;p.actions=0;say(r,p.name+" попал в ловушку и потерял оставшиеся действия!");}
  if(p.artifacts>=3&&p.x===4&&p.y===7){r.winner=p.id;r.phase="ended";say(r,p.name+" собрал три артефакта и нашёл выход!");}
}
function removePlayer(socket,notify){
  for(const r of rooms.values()){
    const i=r.players.findIndex(p=>p.id===socket.id);if(i<0)continue;
    const playing=r.phase==="playing"&&!r.winner,wasCurrent=playing&&i===r.current,name=r.players[i].name;
    r.players.splice(i,1);socket.leave(r.code);if(notify)socket.emit("leftRoom");
    if(!r.players.length){rooms.delete(r.code);continue;}
    if(playing){
      if(i<r.current)r.current--;
      else if(wasCurrent){if(r.current>=r.players.length){r.current=0;r.round++;}r.players[r.current].actions=2;}
      if(r.round>12){const ranked=[...r.players].sort((a,b)=>b.artifacts-a.artifacts);r.winner=ranked[0].id;r.phase="ended";say(r,"Время вышло! Побеждает "+ranked[0].name+".");}
    }else if(r.current>=r.players.length)r.current=0;
    say(r,name+" покинул комнату.");emitRoom(r);
  }
}
io.on("connection",socket=>{
  socket.on("create",name=>{
    let c;do{c=code();}while(rooms.has(c));
    const r={code:c,phase:"lobby",round:0,current:0,players:[],board:[],log:[],winner:null};
    r.players.push({id:socket.id,name:String(name||"Игрок").slice(0,18),x:1,y:1,actions:2,artifacts:0,alive:true});
    rooms.set(c,r);socket.join(c);socket.emit("joined",{code:c});emitRoom(r);
  });
  socket.on("join",({code:c,name})=>{
    const r=rooms.get(String(c||"").toUpperCase());
    if(!r)return socket.emit("errorMsg","Комната не найдена.");
    if(r.phase!=="lobby")return socket.emit("errorMsg","Игра уже началась.");
    if(r.players.length>=6)return socket.emit("errorMsg","В комнате уже 6 игроков.");
    if(r.players.some(p=>p.id===socket.id))return;
    r.players.push({id:socket.id,name:String(name||"Игрок").slice(0,18),x:1,y:1,actions:2,artifacts:0,alive:true});
    socket.join(r.code);socket.emit("joined",{code:r.code});emitRoom(r);
  });
  socket.on("start",()=>{
    const r=[...rooms.values()].find(x=>x.players.some(p=>p.id===socket.id));
    if(!r||r.players[0].id!==socket.id)return;
    if(r.players.length<5)return socket.emit("errorMsg","Нужно минимум 5 игроков.");
    if(r.phase==="lobby")start(r);
  });
  socket.on("leaveRoom",()=>removePlayer(socket,true));
  socket.on("act",({type,x,y})=>{
    const r=[...rooms.values()].find(x=>x.players.some(p=>p.id===socket.id));
    if(!r||r.phase!=="playing"||!currentPlayer(r,socket.id))return;
    const p=r.players.find(x=>x.id===socket.id);if(p.actions<=0)return;
    if(type==="move"){
      if(Math.abs(x-p.x)+Math.abs(y-p.y)!==1||!inside(x,y)||r.board[y][x].wall||occupied(r,x,y,p.id))return;
      p.x=x;p.y=y;spend(p);revealItem(r,p);say(r,p.name+" переместился.");
    }else if(type==="wall"){
      if(!inside(x,y)||Math.abs(x-p.x)+Math.abs(y-p.y)>2||r.board[y][x].item||r.players.some(q=>q.x===x&&q.y===y))return;
      r.board[y][x].wall=!r.board[y][x].wall;spend(p);say(r,p.name+(r.board[y][x].wall?" поставил стену.":" открыл проход."));
    }else if(type==="trap"){
      if(!inside(x,y)||Math.abs(x-p.x)+Math.abs(y-p.y)>1||r.board[y][x].wall||r.board[y][x].trap)return;
      r.board[y][x].trap=true;spend(p);say(r,p.name+" установил ловушку.");
    }else if(type==="pass"){spend(p,2);say(r,p.name+" пропускает ход.");}else return;
    if(r.winner){emitRoom(r);return;}if(p.actions<=0)nextTurn(r);else emitRoom(r);
  });
  socket.on("disconnect",()=>removePlayer(socket,false));
});
const port=process.env.PORT||3000;
server.listen(port,()=>console.log("Game running on "+port));
