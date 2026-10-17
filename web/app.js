const post = async (url, data) => {
  const response = await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) });
  if (!response.ok) throw new Error((await response.json()).error || 'Request failed');
  return response.json();
};
function holdButton(button, action) {
  const down = e => { e.preventDefault(); if (!button.dataset.down) { button.dataset.down='1'; action(true); } };
  const up = e => { if (button.dataset.down) { delete button.dataset.down; action(false); } };
  button.addEventListener('pointerdown', down); window.addEventListener('pointerup', up); button.addEventListener('pointerleave', e => { if (e.buttons) up(e); });
}
function faderMarkup(index, label) { return `<div class="fader-box"><input type="range" min="0" max="127" value="0" data-fader="${index}" aria-label="${label} fader"><span class="fader-value" id="fval-${index}">0%</span></div>`; }
function encoderMarkup(index, title='') { return `<div class="enc-box"><button data-turn="${index}" data-dir="-1" aria-label="Turn ${index} left">−</button><span class="enc-value" id="eval-${index}">0</span><button data-turn="${index}" data-dir="1" aria-label="Turn ${index} right">+</button></div>`; }
function build() {
  const channels = document.querySelector('#channels');
  for (let ch=1; ch<=8; ch++) {
    const col = document.createElement('div'); 
    col.className = 'channel-col';
    
    // Helper to generate the exact button number based on the previous math
    const btn = (b) => `<button class="led-button" data-channel="${ch}" data-button="${b}">${40-(b-1)*10}X</button>`;
    
    // Assembles: Encoder -> BTN 40 -> BTN 30 -> BTN 20 -> Fader -> BTN 10
    col.innerHTML = `
      <span class="ch-number">CH ${ch}</span>
      ${encoderMarkup(ch)}
      <button class="led-button encoder-push" data-encoder-push="${ch}">Push</button>
      ${btn(1)}
      ${btn(2)}
      ${btn(3)}
      ${faderMarkup(ch, `Channel ${ch}`)}
      ${btn(4)}
    `;
    channels.append(col);
  }
  
  document.querySelector('#master').innerHTML=`<strong>Master fader</strong>${faderMarkup(9,'Master')}`;
  const right=document.querySelector('#right-encoders');
  for(let i=9;i<=16;i++){ const card=document.createElement('div');card.className='encoder-card';card.innerHTML=`<div>${i<=12?`MA3 Encoder ${i-8}`:i===13?'Speed Master':i===14?'Grand Master':'Encoder'} </div>${encoderMarkup(i)}`;right.append(card); }
  // Attach Event Listeners
  document.querySelectorAll('[data-channel]').forEach(b=>holdButton(b,pressed=>post('/api/control',{type:'channel',index:+b.dataset.channel,button:+b.dataset.button,pressed})));
  document.querySelector('[data-special="1"]').addEventListener('click',()=>post('/api/control',{type:'shift',phase:'toggle'}));
  document.querySelectorAll('[data-special]:not([data-special="1"])').forEach(b=>holdButton(b,pressed=>post('/api/control',{type:'special',index:+b.dataset.special,pressed})));
  document.querySelectorAll('[data-turn]').forEach(b=>b.addEventListener('click',()=>post('/api/control',{type:'encoder',index:+b.dataset.turn,phase:'turn',direction:+b.dataset.dir})));
  document.querySelectorAll('[data-encoder-push]').forEach(b=>holdButton(b,pressed=>post('/api/control',{type:'encoder',index:+b.dataset.encoderPush,phase:'press',pressed})));
  document.querySelectorAll('[data-fader]').forEach(input=>{
    const index=+input.dataset.fader;
    input.addEventListener('pointerdown',()=>post('/api/control',{type:'fader',index,phase:'touch',pressed:true}));
    input.addEventListener('input',()=>post('/api/control',{type:'fader',index,phase:'move',value:+input.value}));
    input.addEventListener('change',()=>post('/api/control',{type:'fader',index,phase:'touch',pressed:false}));
    input.addEventListener('pointerup',()=>post('/api/control',{type:'fader',index,phase:'touch',pressed:false}));
  });
  document.querySelectorAll('.encoder-card').forEach((card,i)=>{const n=i+9; const push=document.createElement('button');push.textContent='Push';push.className='led-button';holdButton(push,pressed=>post('/api/control',{type:'encoder',index:n,phase:'press',pressed}));card.append(push);});
}
function refresh() {
  fetch('/api/state').then(r=>r.json()).then(state=>{
    document.querySelector('#connection').textContent=state.virtual?'Virtual controller active':'X-Touch connected';
    document.querySelector('#mode-info').textContent=state.virtual?'No X-Touch MIDI device found. Web controls are running in virtual mode.':'X-Touch MIDI device connected.';
    if(!document.querySelector('#touch-mode').dataset.dirty)document.querySelector('#touch-mode').value=state.touchToSelect;
    if(!document.querySelector('#ma3-host').dataset.dirty)document.querySelector('#ma3-host').value=state.ma3Host;
    if(!document.querySelector('#ma3-input-port').dataset.dirty)document.querySelector('#ma3-input-port').value=state.ma3InputPort;
    if(!document.querySelector('#feedback-port').dataset.dirty)document.querySelector('#feedback-port').value=state.feedbackPort;
    if(!document.querySelector('#osc-plugin-name').dataset.dirty)document.querySelector('#osc-plugin-name').value=state.oscPluginName||'';
    document.querySelectorAll('.configured-input-port').forEach(el=>el.textContent=state.ma3InputPort);
    document.querySelectorAll('.configured-feedback-port').forEach(el=>el.textContent=state.feedbackPort);
    const oscStatus=document.querySelector('#osc-status');
    oscStatus.classList.toggle('stale',Boolean(state.osc.error));
    if(state.osc.status==='error')oscStatus.textContent='error: no packets received after startup recovery · MA-SHIFT LED is blinking';
    else if(state.osc.status==='recovering')oscStatus.textContent='No startup feedback; cycling OSC Output and restarting the feedback plugin…';
    else if(state.osc.status==='waiting')oscStatus.textContent='Waiting 10 seconds for startup OSC feedback…';
    else oscStatus.textContent=`Listening on 0.0.0.0:${state.feedbackPort}; received ${state.osc.receivedCount} packets. Last: ${state.osc.lastAddress} (${new Date(state.osc.lastMessageAt).toLocaleTimeString()}).`;
    if(!state.osc.listening)oscStatus.textContent+=` · Feedback listener unavailable${state.osc.lastError?`: ${state.osc.lastError}`:''}`;
    oscStatus.textContent+=state.osc.outputEnabled===null?' · OSC Output state not confirmed':` · OSC Output last commanded ${state.osc.outputEnabled?'on':'off'}`;
    document.querySelector('#specials').classList.toggle('shift-active',Boolean(state.maShift));
    for(const [i,f] of Object.entries(state.faders)){const input=document.querySelector(`[data-fader="${i}"]`);if(input&&document.activeElement!==input)input.value=f.value;const out=document.querySelector(`#fval-${i}`);if(out)out.textContent=`${Math.round(f.value/127*100)}%`;}
    for(const [i,e] of Object.entries(state.encoders)){const val=document.querySelector(`#eval-${i}`);if(val)val.textContent=Math.round(e.value/127*100);const push=document.querySelector(`.encoder-card:nth-child(${i-8}) .led-button`);const channelPush=document.querySelector(`[data-encoder-push="${i}"]`);const ledClass=`led-button ${e.led==='on'?'on':e.led==='blink'?'blink':''} ${e.pressed?'pressed':''}`;if(push)push.className=ledClass;if(channelPush)channelPush.className=`${ledClass} encoder-push`;}
    for(const [key,b] of Object.entries(state.buttons)){const el=document.querySelector(`[data-channel="${key.split('-')[0]}"][data-button="${key.split('-')[1]}"]`);if(el)el.className=`led-button ${b.led==='on'?'on':b.led==='blink'?'blink':''}`;}
    for(const [i,b] of Object.entries(state.special)){const el=document.querySelector(`[data-special="${i}"]`);if(el)el.className=`led-button ${b.led==='on'?'on':b.led==='blink'?'blink':''}`;}
  }).catch(()=>{document.querySelector('#connection').textContent='Bridge unavailable';});
}
build(); refresh(); setInterval(refresh,500);
document.querySelectorAll('.tab').forEach(tab=>tab.addEventListener('click',()=>{document.querySelectorAll('.tab,.page').forEach(el=>el.classList.remove('active'));tab.classList.add('active');document.querySelector(`#${tab.dataset.page}`).classList.add('active');}));
document.querySelectorAll('#touch-mode,#ma3-host,#ma3-input-port,#feedback-port,#osc-plugin-name').forEach(input=>input.addEventListener('change',e=>e.currentTarget.dataset.dirty='1'));
document.querySelector('#save-settings').addEventListener('click',async()=>{const status=document.querySelector('#save-status');try{await post('/api/settings',{touchToSelect:document.querySelector('#touch-mode').value,ma3Host:document.querySelector('#ma3-host').value.trim(),ma3InputPort:+document.querySelector('#ma3-input-port').value,feedbackPort:+document.querySelector('#feedback-port').value,oscPluginName:document.querySelector('#osc-plugin-name').value.trim()});document.querySelectorAll('#touch-mode,#ma3-host,#ma3-input-port,#feedback-port,#osc-plugin-name').forEach(el=>delete el.dataset.dirty);status.textContent='Saved';setTimeout(()=>status.textContent='',1800);}catch(e){status.textContent=e.message;}});
async function runOscAction(action, enabled) {
  const status=document.querySelector('#osc-action-status');
  try { await post('/api/osc/action',{action,enabled}); status.textContent=action==='rebind'?'Feedback port reclaimed':'Command sent'; setTimeout(()=>status.textContent='',1800); }
  catch(e) { status.textContent=e.message; }
}
document.querySelector('#osc-output-on').addEventListener('click',()=>runOscAction('output',true));
document.querySelector('#osc-output-off').addEventListener('click',()=>runOscAction('output',false));
document.querySelector('#rebind-osc-feedback').addEventListener('click',()=>runOscAction('rebind'));
document.querySelector('#restart-osc-plugin').addEventListener('click',()=>runOscAction('restart-plugin'));
