import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useMotionValue, useReducedMotion, useSpring } from 'motion/react';
import { Activity, Bell, CalendarDays, Check, ChevronRight, CircleHelp, Compass, ListTodo, Moon, Pencil, Plus, Sparkles, Sun, Trash2, X } from 'lucide-react';
import { api } from './api.js';
import { AIStudio, FocusView, GoalMapView, InsightsView, PlannerView } from './views.jsx';
import { placeTourTooltip } from './tourGeometry.js';

const nav = [
  ['today', 'Today', ListTodo], ['studio', 'Brain dump', Sparkles], ['planner', 'Daily plan', CalendarDays],
  ['focus', 'Focus', Activity], ['map', 'Goal map', Compass], ['insights', 'Insights', Activity],
];
const TOUR_VERSION = 'atlas-onboarding-v1';
const tourSteps = [
  {view:'today',target:'.task-head',title:'Today',body:'See what is on your schedule for today.'},
  {view:'studio',target:'.ai-capture-fields',title:'Brain Dump',body:'Write what is on your mind. Review the suggested tasks before saving them.'},
  {view:'planner',target:'.planner-controls input[type=date]',title:'Daily plan',body:'Fit tasks into the time and energy you have. Review the plan before saving.'},
  {view:'focus',target:'.focus-orb svg',title:'Focus',body:'Pick a task and timer, then give it your attention.'},
  {view:'map',target:'.map-switch',title:'Goal Map',body:'See how your goals, projects and tasks connect.'},
  {view:'insights',target:'.insight-grid .bar-chart, .insights-empty',title:'Insights',body:'Track progress using your real task and focus history.'},
];
const asReminderInstant=(value)=>value?new Date(value).toISOString():null;
const dueEnd=(date)=>date?new Date(`${date}T23:59:00`).toISOString():null;
const todayKey=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
const dateInputValue=(iso)=>{if(!iso)return '';const d=new Date(iso);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16)};

function TourDialog({step,onStep,onClose,reduced}) {
  const dialog=useRef(null),lastFocus=useRef(null),[spot,setSpot]=useState(null),[placement,setPlacement]=useState(null);
  useEffect(()=>{
    lastFocus.current=document.activeElement;
    const root=document.documentElement,prior=root.style.overflow;
    root.style.overflow='hidden';
    let el=null,observer=null,focusId=null,settled=false,frameOne=0,frameTwo=0,searchFrame=0;
    const update=()=>{
      if(!el)return;
      const r=el.getBoundingClientRect();if(r.width<1||r.height<1)return;
      const clearance=14,vw=innerWidth,vh=innerHeight,cs=getComputedStyle(el);
      const radius=el.dataset.tourShape==='circle'?Math.min(r.width,r.height)/2+clearance:Math.min(parseFloat(cs.borderTopLeftRadius)||0,80)+clearance;
      const x=Math.max(0,r.left-clearance),y=Math.max(0,r.top-clearance),right=Math.min(vw,r.right+clearance),bottom=Math.min(vh,r.bottom+clearance);
      const target={top:y,left:x,width:right-x,height:bottom-y,right,bottom,radius};
      setSpot(target);
      const tip=dialog.current?.getBoundingClientRect();if(!tip)return;
      const next=placeTourTooltip(target,{width:tip.width,height:tip.height},{width:vw,height:vh});
      setPlacement(next);
    };
    const attach=()=>{
      if(settled)return;
      const selector=tourSteps[step].target;
      el=[...document.querySelectorAll(selector)].find((candidate)=>{const r=candidate.getBoundingClientRect(),s=getComputedStyle(candidate);return r.width>1&&r.height>1&&s.display!=='none'&&s.visibility!=='hidden'&&Number(s.opacity||1)>.05});
      if(!el){if(performance.now()<searchDeadline&&!searchFrame)searchFrame=requestAnimationFrame(()=>{searchFrame=0;attach()});return;}
      settled=true;
      el.scrollIntoView({block:'center',behavior:reduced?'auto':'smooth'});
      el.classList.add('tour-highlight');
      observer=new ResizeObserver(update);observer.observe(el);observer.observe(document.body);
      window.addEventListener('resize',update);window.addEventListener('scroll',update,true);
      focusId=setTimeout(()=>dialog.current?.focus(),250);
      frameOne=requestAnimationFrame(()=>{frameTwo=requestAnimationFrame(()=>{if(dialog.current)observer.observe(dialog.current);update()})});
    };
    const searchDeadline=performance.now()+4000;
    const mutation=new MutationObserver(attach);mutation.observe(document.body,{childList:true,subtree:true});
    attach();
    return()=>{
      clearTimeout(focusId);cancelAnimationFrame(searchFrame);cancelAnimationFrame(frameOne);cancelAnimationFrame(frameTwo);mutation.disconnect();observer?.disconnect();
      window.removeEventListener('resize',update);window.removeEventListener('scroll',update,true);
      root.style.overflow=prior;el?.classList.remove('tour-highlight');lastFocus.current?.focus?.();
    };
  },[step,reduced]);
  useEffect(()=>{const key=(e)=>{if(e.key==='Escape'){e.preventDefault();onClose('dismiss')}if(e.key==='ArrowRight')onStep(Math.min(tourSteps.length-1,step+1));if(e.key==='ArrowLeft'&&step>0)onStep(step-1)};document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key)},[step,onStep,onClose]);
  if(!spot)return null;
  const x=spot.left,y=spot.top,w=spot.width,h=spot.height;
  return <div className="tour-layer"><svg className="tour-shade" aria-hidden="true"><defs><mask id="tour-cutout"><rect width="100%" height="100%" fill="white"/><rect x={x} y={y} width={w} height={h} rx={spot.radius} fill="black"/></mask></defs><rect width="100%" height="100%" fill="rgba(8,14,11,.68)" mask="url(#tour-cutout)"/></svg><div className="tour-spotlight" aria-hidden="true" style={{left:x,top:y,width:w,height:h,borderRadius:spot.radius}}/><section className={`tour-dialog tour-tooltip panel ${placement?.side||'bottom'}`} style={placement?{top:placement.top,left:placement.left,visibility:'visible','--pointer-x':`${placement.pointerX}px`,'--pointer-y':`${placement.pointerY}px`}:{visibility:'hidden',top:0,left:0}} role="dialog" aria-modal="false" aria-labelledby="tour-title" aria-describedby="tour-body" tabIndex={-1} ref={dialog}><span className="label">QUICK TOUR · {step+1} OF {tourSteps.length}</span><h2 id="tour-title">{tourSteps[step].title}</h2><p id="tour-body">{tourSteps[step].body}</p><div className="tour-progress" aria-hidden="true">{tourSteps.map((_,i)=><i key={i} className={i<=step?'filled':''}/>)}</div><div className="tour-actions"><button className="quiet-button" onClick={()=>onClose('skip')}>Skip</button><span/>{step>0&&<button className="quiet-button" onClick={()=>onStep(step-1)}>Back</button>}<button className="primary-button" onClick={()=>step===tourSteps.length-1?onClose('finish'):onStep(step+1)}>{step===tourSteps.length-1?'Finish':'Next'}</button></div></section></div>;
}

function MagneticButton({ children, disabled, onClick, type = 'submit' }) {
  const reduce = useReducedMotion(), x = useMotionValue(0), y = useMotionValue(0);
  const sx = useSpring(x, { stiffness: 260, damping: 18 }), sy = useSpring(y, { stiffness: 260, damping: 18 });
  return <motion.button type={type} className="primary-button magnetic" disabled={disabled} onClick={onClick}
    style={reduce ? undefined : { x: sx, y: sy }}
    onPointerMove={(e) => { if (reduce || e.pointerType !== 'mouse') return; const r=e.currentTarget.getBoundingClientRect(); x.set((e.clientX-r.left-r.width/2)*.16); y.set((e.clientY-r.top-r.height/2)*.2); }}
    onPointerLeave={() => { x.set(0); y.set(0); }} whileTap={reduce ? undefined : { scale: .97 }}>{children}</motion.button>;
}

function preference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Preferences are optional. */ }
}

export default function App() {
  const [tasks, setTasks] = useState([]), [goals, setGoals] = useState([]), [projects, setProjects] = useState([]), [dailyPlans, setDailyPlans] = useState([]), [focusSessions, setFocusSessions] = useState([]);
  const [attempt, retry] = useState(0);
  const [startupError, setStartupError] = useState('');
  const [slow, setSlow] = useState(false);
  const [adding, setAdding] = useState(false);
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [input, setInput] = useState(''), [filter, setFilter] = useState('All'), [editing, setEditing] = useState(''), [editText, setEditText] = useState('');
  const [theme, setTheme] = useState(() => preference('atlas-theme') || (preference('taskflow-theme') === 'dark' ? 'dark' : 'botanical'));
  const [view, setView] = useState('today'), [celebrate, setCelebrate] = useState(false);
  const [taskView,setTaskView]=useState('today'),[calendarToday,setCalendarToday]=useState(todayKey()),[scheduledDate,setScheduledDate]=useState(''),[dueDate,setDueDate]=useState(''),[reminderInput,setReminderInput]=useState(''),[editingTask,setEditingTask]=useState(null),[reminders,setReminders]=useState([]),[reminderError,setReminderError]=useState(''),[noticeOpen,setNoticeOpen]=useState(false),[notificationBusy,setNotificationBusy]=useState(false);
  const [tourStep,setTourStep]=useState(null),tourOrigin=useRef(null);
  const reduced = useReducedMotion();

  const refresh = useCallback(async () => {
    {
      const ws = await api.getWorkspace();
      setTasks(ws.tasks || []); setGoals(ws.goals || []); setProjects(ws.projects || []);
      setDailyPlans(ws.dailyPlans || []);
    }
    const now = new Date(), start = new Date(now); start.setDate(start.getDate() - 7); start.setHours(0, 0, 0, 0);
    const end = new Date(now); end.setHours(0, 0, 0, 0); end.setDate(end.getDate() + 1);
    try { const history = await api.getFocusSessions(start.toISOString(), end.toISOString()); setFocusSessions(history.sessions || []); }
    catch { setFocusSessions([]); }
  }, []);

  useEffect(() => { document.documentElement.dataset.theme = theme; remember('atlas-theme', theme); }, [theme]);
  useEffect(()=>{if(!loading && !startupError && !preference(TOUR_VERSION)){tourOrigin.current={kind:'first'};const id=setTimeout(()=>setTourStep(0),450);return()=>clearTimeout(id)}},[loading,startupError]);
  const closeTour=useCallback((outcome='dismiss')=>{const original=tourOrigin.current,replay=original?.kind==='replay';remember(TOUR_VERSION,JSON.stringify({status:outcome==='finish'?'completed':'skipped',completedAt:outcome==='finish'?new Date().toISOString():undefined,skippedAt:outcome==='finish'?undefined:new Date().toISOString()}));setTourStep(null);if(replay){setView(original.view);setTimeout(()=>{window.scrollTo({top:original.scrollY,behavior:reduced?'auto':'smooth'});document.querySelector('#atlas-help')?.focus()},80)}else{setView('today');setTimeout(()=>{window.scrollTo({top:0,behavior:reduced?'auto':'smooth'});document.querySelector('.brand')?.focus()},80)}tourOrigin.current=null;},[reduced]);
  function moveTour(step){setTourStep(step);setView(tourSteps[step].view)}
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => setSlow(true), 3000);
    // Defer until after Strict Mode's initial cleanup. Only retry reads on request.
    Promise.resolve().then(() => active && refresh())
      .catch(err => { if (active) setStartupError(err.message); })
      .finally(() => {
        clearTimeout(timer);
        if (active) setLoading(false);
      });
    return () => { active = false; clearTimeout(timer); };
  }, [attempt, refresh]);
  useEffect(()=>{const tick=()=>{const day=todayKey();setCalendarToday((old)=>old===day?old:day)};tick();const id=setInterval(tick,30000);return()=>clearInterval(id)},[]);
  const loadReminders=useCallback(async()=>{try{const r=await api.getReminders();setReminders(r.reminders||[]);setReminderError('')}catch(e){setReminderError(e.message||'Reminders are temporarily unavailable. Check your connection and retry.')}},[]);
  useEffect(()=>{if(loading || startupError)return;let alive=true;const poll=async()=>{try{const due=await api.getReminders('pending',new Date().toISOString());if(!alive)return;for(const reminder of due.reminders||[]){const result=await api.updateReminder(reminder.id,'claim');if(!result.claimed)continue;const task=tasks.find((t)=>t.id===reminder.taskId);if(document.hidden&&typeof Notification!=='undefined'&&Notification.permission==='granted')new Notification('Atlas reminder',{body:task?.title||'A task reminder is due.'});}await loadReminders()}catch(e){setReminderError(e.message||'Reminders are temporarily unavailable. Check your connection and retry.')} };poll();const timer=setInterval(poll,60000);const wake=()=>{if(document.visibilityState==='visible')poll()};document.addEventListener('visibilitychange',wake);return()=>{alive=false;clearInterval(timer);document.removeEventListener('visibilitychange',wake)}},[tasks,loadReminders,loading,startupError]);

  const todayTasks=tasks.filter(t=>(!t.completed&&(t.scheduledDate===calendarToday||(t.scheduledDate&&t.scheduledDate<calendarToday)||(t.dueAt&&Date.parse(t.dueAt)<Date.now())))||(t.completed&&t.scheduledDate===calendarToday));
  const completed=todayTasks.filter(t=>t.completed).length;
  const percent = todayTasks.length ? Math.round(completed / todayTasks.length * 100) : 0;
  const shown = useMemo(() => {const now=Date.now();const overdue=(t)=>(t.scheduledDate&&t.scheduledDate<calendarToday)||(!t.completed&&t.dueAt&&Date.parse(t.dueAt)<now);if(taskView==='completed')return tasks.filter(t=>t.completed);if(taskView==='all')return tasks;if(taskView==='upcoming')return tasks.filter(t=>!t.completed&&t.scheduledDate>calendarToday).sort((a,b)=>a.scheduledDate.localeCompare(b.scheduledDate)||a.title.localeCompare(b.title));return tasks.filter(t=>!t.completed&&(t.scheduledDate===calendarToday||overdue(t)))},[tasks,taskView,calendarToday]);
  const upcomingGroups=useMemo(()=>{const map=new Map();shown.forEach((t)=>{if(!map.has(t.scheduledDate))map.set(t.scheduledDate,[]);map.get(t.scheduledDate).push(t)});return [...map].sort(([a],[b])=>a.localeCompare(b))},[shown]);

  const [addedMessage, setAddedMessage] = useState('');
  useEffect(() => {
    if (!addedMessage) return;
    const timer = setTimeout(() => setAddedMessage(''), 4500);
    return () => clearTimeout(timer);
  }, [addedMessage, taskView]);

  async function addTask(e) {
    e.preventDefault();
    const title = input.trim();
    if (!title || adding) return;
    setAdding(true);
    setAddedMessage('');
    setError('');
    try {
      const { task } = await api.createTask({
        title,
        scheduledDate: scheduledDate || (taskView === 'today' ? todayKey() : null),
        dueAt: dueEnd(dueDate),
        reminderAt: asReminderInstant(reminderInput)
      });
      const today = todayKey();
      setCalendarToday(today);
      setTasks(all => [task, ...all]);
      setAddedMessage(!task.scheduledDate ? 'Task added to All tasks.' :
        task.scheduledDate === today ? 'Task added to Today.' :
        task.scheduledDate > today ? 'Task scheduled. Find it in Upcoming.' : 'Task added to Today as overdue.');
      setInput('');
      setScheduledDate('');
      setDueDate('');
      setReminderInput('');
      await loadReminders();
    } catch (e) {
      setError(e.message || 'Could not save that task. Try again.');
    } finally {
      setAdding(false);
    }
  }
  async function updateTask(id, patch) { try { const { task } = await api.updateTask(id, patch); setTasks((all) => { const next=all.map((t) => t.id === id ? task : t); if (patch.completed && next.length && next.every((t) => t.completed)) { setCelebrate(true); setTimeout(() => setCelebrate(false), 2200); } return next; }); } catch (e) { setError(e.message || 'Could not update that task.'); } }
  async function saveTaskDetails(e){e.preventDefault();if(!editingTask)return;try{const {task}=await api.updateTask(editingTask.id,{title:editingTask.title.trim(),scheduledDate:editingTask.scheduledDate||null,dueAt:dueEnd(editingTask.dueDate||''),reminderAt:asReminderInstant(editingTask.reminderLocal||'')});setTasks(all=>all.map(t=>t.id===task.id?task:t));setEditingTask(null);await loadReminders()}catch(e){setError(e.message||'Could not update this task. Your changes are still open.')}}
  async function deleteTask(id) {const task=tasks.find(t=>t.id===id);if(!window.confirm(`Delete “${task?.title||'this task'}”? This cannot be undone.`))return;try { await api.deleteTask(id); setTasks((all) => all.filter((t) => t.id !== id));await loadReminders(); } catch (e) { setError(e.message || 'Could not delete that task.'); } }
  const addAcceptedTasks = useCallback(async (created) => { setTasks((all) => [...created, ...all]); }, []);

  if (loading || startupError) return <main className="atlas-app empty startup">
    <strong role={loading ? 'status' : 'alert'}>
      {loading ? (slow ? 'Waking up your workspace…' : 'Opening Atlas…') : startupError}
    </strong>
    {loading && slow && <span>The first visit after a break can take about a minute.</span>}
    {startupError && <button className="primary-button" onClick={() => {
      setStartupError(''); setSlow(false); setLoading(true); retry(n => n + 1);
    }}>Try again</button>}
  </main>;
  return <div className="atlas-app">
    <AnimatePresence>{celebrate && <motion.div className="confetti" aria-hidden="true" initial={{opacity:1}} exit={{opacity:0}}>{Array.from({length:24},(_,i)=><i key={i} style={{left:`${(i*37)%100}%`,background:['#6f9b80','#c59c57','#a97668','#6c879b'][i%4],transform:`rotate(${i*23}deg)`,animationDelay:`${(i%8)*.08}s`}}/>)}</motion.div>}</AnimatePresence>
    <header className="atlas-header"><a className="brand" href="#today" onClick={(e) => { e.preventDefault(); setView('today'); }}><span className="brand-icon"><span className="atlas-mark">A</span></span><span>atlas</span></a>
      <nav className="main-nav" aria-label="Workspace">{nav.map(([id, label, Icon]) => <button key={id} className={view === id ? 'active' : ''} aria-label={label} onClick={() => setView(id)} aria-current={view === id ? 'page' : undefined}><Icon size={15}/><span>{label}</span></button>)}</nav>
      <div className="nav-right"><span className="date">YOUR SPACE, IN FOCUS <i className="dot"/></span><div className="notification-anchor"><button className="help-toggle notification-toggle" onClick={()=>{setNoticeOpen(!noticeOpen);loadReminders()}} aria-label={`Notifications${reminders.some(r=>r.status==='delivered')?' unread':''}`} title="Notifications"><Bell size={16}/><span>Notifications</span>{reminders.some(r=>r.status==='delivered')&&<i aria-hidden="true"/>}</button>{noticeOpen&&<section className="notification-centre panel" aria-label="Notification centre"><div className="notification-title"><strong>Notifications</strong><button className="quiet-button" onClick={()=>setNoticeOpen(false)} aria-label="Close notifications"><X size={15}/></button></div><p>Reminders are checked while Atlas is open. Closed-app delivery is not reliable.</p>{typeof Notification!=='undefined'&&Notification.permission==='default'&&<button className="quiet-button" onClick={async()=>{setNotificationBusy(true);try{await Notification.requestPermission()}finally{setNotificationBusy(false)}}} disabled={notificationBusy}>Enable browser notifications</button>}{reminderError&&<p className="inline-error" role="alert">{reminderError} Try again by reopening Notifications.</p>}{reminders.filter(r=>r.status==='pending'||r.status==='delivered').length===0?<span className="notification-empty">You’re all caught up.</span>:reminders.filter(r=>r.status==='pending'||r.status==='delivered').map(r=>{const task=tasks.find(t=>t.id===r.taskId);return <article className="notification-row" key={r.id}><strong>{task?.title||'Task reminder'}</strong><small>{new Date(r.scheduledFor).toLocaleString()}</small><div><button className="quiet-button" onClick={async()=>{await api.updateReminder(r.id,'read');await loadReminders()}}>Read</button><button className="quiet-button" onClick={async()=>{await api.updateReminder(r.id,'snooze',{snoozeMinutes:10});await loadReminders()}}>Snooze 10 min</button><button className="quiet-button" onClick={async()=>{await api.updateReminder(r.id,'dismiss');await loadReminders()}}>Dismiss</button></div></article>})}</section>}</div><button id="atlas-help" className="help-toggle" onClick={()=>{tourOrigin.current={kind:'replay',view,scrollY:window.scrollY};setTourStep(0);setView(tourSteps[0].view)}} aria-label="Open Atlas quick tour" title="Quick tour"><CircleHelp size={16}/><span>Help</span></button><button className="theme-toggle" onClick={() => setTheme(theme === 'dark' ? 'botanical' : 'dark')} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>{theme === 'dark' ? <Sun size={16}/> : <Moon size={16}/>}</button></div>
    </header>

    <main className="atlas-main">
      <div className="view-host">
        {view === 'today' && <motion.div key="today" className="home-view" initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reduced ? undefined : { opacity: 0, y: -5 }} transition={{ duration: .2 }}>
          <section className="intro"><div className="eyebrow"><Sparkles size={14}/> A LITTLE MORE CLARITY</div><h1>Make space for<br/><em>what matters.</em></h1><p>One step at a time. You’ve got this.</p><button className="goal-trigger" onClick={() => setView('studio')}><Sparkles size={16}/> Clear your mind <ChevronRight size={15}/></button></section>
          <div className="workspace"><motion.section className="progress card spotlight" initial={reduced ? false : { opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: .1, duration: .45 }} onMouseMove={(e) => { const r=e.currentTarget.getBoundingClientRect(),rx=((e.clientY-r.top)/r.height-.5)*-5,ry=((e.clientX-r.left)/r.width-.5)*6;e.currentTarget.style.setProperty('--mx',`${e.clientX-r.left}px`);e.currentTarget.style.setProperty('--my',`${e.clientY-r.top}px`);e.currentTarget.style.setProperty('--tilt-x',`${rx}deg`);e.currentTarget.style.setProperty('--tilt-y',`${ry}deg`); }} onMouseLeave={(e) => { e.currentTarget.style.setProperty('--tilt-x','0deg'); e.currentTarget.style.setProperty('--tilt-y','0deg'); }}>
            <div className="progress-top"><div><span className="label">TODAY’S PROGRESS</span><h2>{completed}<small> / {todayTasks.length} completed</small></h2></div></div><div className="stats"><motion.div className="ring" animate={{ '--ring': `${percent * 3.6}deg` }} transition={{ type: 'spring', stiffness: 65, damping: 17 }}><div><strong>{percent}%</strong><span>complete</span></div></motion.div><div className="stat-list"><div><span>COMPLETED</span><strong>{String(completed).padStart(2,'0')}</strong></div><div><span>REMAINING</span><strong>{String(todayTasks.length-completed).padStart(2,'0')}</strong></div><div><span>TOTAL TASKS</span><strong>{String(todayTasks.length).padStart(2,'0')}</strong></div></div></div><div className="track"><motion.span animate={{ width: `${percent}%` }} transition={{ type: 'spring', stiffness: 80, damping: 18 }}/></div><div className="progress-foot"><span>{percent===100&&tasks.length?'Beautifully done.':todayTasks.length?`${todayTasks.length-completed} ${todayTasks.length-completed===1?'task':'tasks'} left to go`:'Your next win starts here'}</span><span>{completed} of {todayTasks.length}</span></div>
          </motion.section>
          <section className="tasks"><div className="task-head"><div><span className="label">YOUR TASKS · {new Date(`${calendarToday}T12:00:00`).toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'})}</span><h2>{taskView==='today'?'Today':taskView==='upcoming'?'Upcoming':taskView==='completed'?'Completed':'All tasks'} <span className="count">{shown.length}</span></h2></div><div className="filters" role="tablist" aria-label="Task views">{[['today','Today'],['upcoming','Upcoming'],['all','All tasks'],['completed','Completed']].map(([id,label])=><button key={id} role="tab" aria-selected={taskView===id} className={taskView===id?'active':''} onClick={()=>setTaskView(id)}>{label}</button>)}</div></div>
            <form className="add-form" onSubmit={addTask}><Plus size={19}/><input disabled={adding} value={input} onChange={(e)=>setInput(e.target.value)} placeholder="Add a new task..." aria-label="Add a new task"/><MagneticButton disabled={adding || !input.trim()}>{adding ? 'Adding…' : 'Add task'} <ChevronRight size={15}/></MagneticButton></form><div role="status" className="task-added">{addedMessage}</div><details className="task-date-details"><summary>Set a work date, deadline or reminder</summary><div className="task-date-fields"><label>Work date<input type="date" value={scheduledDate || (taskView === 'today' ? calendarToday : '')} onChange={e=>setScheduledDate(e.target.value)}/></label><label>Deadline<input type="date" value={dueDate} onChange={e=>setDueDate(e.target.value)}/></label><label>Reminder date and time<input type="datetime-local" value={reminderInput} onChange={e=>setReminderInput(e.target.value)}/></label></div><small>Work date and deadline are separate. Reminders are checked while Atlas is open.</small></details>
            {error && <div role="alert" className="error">{error}<button onClick={()=>setError('')} aria-label="Dismiss"><X size={16}/></button></div>}
            {loading ? <div className="empty"><span className="spinner"/>Loading your tasks…</div> : <AnimatePresence mode="popLayout"><motion.div layout className={shown.length?'list':''}>{shown.length ? shown.map((task,index) => <Fragment key={task.id}>{taskView==='upcoming'&&(index===0||shown[index-1]?.scheduledDate!==task.scheduledDate)&&<h3 className="task-date-group">{new Date(`${task.scheduledDate}T12:00:00`).toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'})}</h3>}<motion.article layout key={task.id} className={`task ${task.completed?'is-done':''}`} initial={reduced?false:{opacity:0,y:8}} animate={{opacity:1,y:0}} exit={{opacity:0,scale:.96}} transition={{type:'spring',stiffness:420,damping:32}}><motion.button whileTap={reduced?undefined:{scale:.84}} className="check" onClick={()=>updateTask(task.id,{completed:!task.completed})} aria-label={task.completed?'Mark incomplete':'Mark complete'}>{task.completed&&<motion.span initial={reduced?false:{scale:0}} animate={{scale:1}}><Check size={15}/></motion.span>}</motion.button>{editing===task.id?<form className="edit-form" onSubmit={(e)=>{e.preventDefault();if(editText.trim())updateTask(task.id,{title:editText.trim()});setEditing('')}}><input autoFocus value={editText} onChange={(e)=>setEditText(e.target.value)} aria-label="Edit task title"/><button aria-label="Save"><Check size={16}/></button><button type="button" onClick={()=>setEditing('')} aria-label="Cancel"><X size={16}/></button></form>:<><div className="task-copy"><span className="task-title">{task.title}</span>{task.scheduledDate&&<small>Work date · {new Date(`${task.scheduledDate}T12:00:00`).toLocaleDateString()}</small>}{task.dueAt&&<small>Deadline · {new Date(task.dueAt).toLocaleDateString()}</small>}{task.reminderAt&&<small>Reminder · {new Date(task.reminderAt).toLocaleString()}</small>}</div><div className="actions"><button onClick={()=>setEditingTask({...task,dueDate:task.dueAt?task.dueAt.slice(0,10):'',reminderLocal:dateInputValue(task.reminderAt)})} aria-label="Edit task details"><Pencil size={16}/></button><button onClick={()=>deleteTask(task.id)} aria-label="Delete task"><Trash2 size={16}/></button></div></>}</motion.article></Fragment>) : <motion.div className="empty" initial={reduced?false:{opacity:0,y:8}} animate={{opacity:1,y:0}}><div className="empty-icon"><Check size={22}/></div><strong>{taskView==='today'?'Nothing scheduled for today.':taskView==='upcoming'?'No upcoming tasks.':taskView==='completed'?'No completed tasks yet.':'No tasks yet.'}</strong><span>{taskView==='today'?'Set a work date to bring a task into Today, or review all tasks.':taskView==='upcoming'?'Tasks with future work dates will be grouped here.':taskView==='completed'?'Complete a task and it will appear here.':'Add a task to get started.'}</span>{taskView==='today'&&<button className="quiet-button" onClick={()=>setTaskView('all')}>View all tasks</button>}</motion.div>}</motion.div></AnimatePresence>}
          </section>
          </div><footer><span>Small steps add up.</span><span>Made for your momentum <b className="heart">✳</b></span></footer>
        </motion.div>}
        {view === 'studio' && <motion.div key="studio" initial={reduced?false:{opacity:0,y:8}} animate={{opacity:1,y:0}} exit={{opacity:0}}><AIStudio tasks={tasks} goals={goals} refresh={refresh} onTasksAdded={addAcceptedTasks}/></motion.div>}
        {view === 'planner' && <motion.div key="planner" initial={reduced?false:{opacity:0,y:8}} animate={{opacity:1,y:0}} exit={{opacity:0}}><PlannerView tasks={tasks} savedPlans={dailyPlans} refresh={refresh}/></motion.div>}
        {view === 'focus' && <motion.div key="focus" initial={reduced?false:{opacity:0,y:8}} animate={{opacity:1,y:0}} exit={{opacity:0}}><FocusView tasks={tasks} sessions={focusSessions} refresh={refresh}/></motion.div>}
        {view === 'map' && <motion.div key="map" initial={reduced?false:{opacity:0,y:8}} animate={{opacity:1,y:0}} exit={{opacity:0}}><GoalMapView goals={goals} projects={projects} tasks={tasks} onSelect={()=>{}}/></motion.div>}
        {view === 'insights' && <motion.div key="insights" initial={reduced?false:{opacity:0,y:8}} animate={{opacity:1,y:0}} exit={{opacity:0}}><InsightsView tasks={tasks} goals={goals}/></motion.div>}
      </div>
    </main>
    {tourStep!==null&&<TourDialog step={tourStep} onStep={moveTour} onClose={closeTour} reduced={reduced}/>}
    {editingTask&&<div className="tour-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setEditingTask(null)}}><form className="task-editor panel" role="dialog" aria-modal="true" aria-labelledby="task-editor-title" onSubmit={saveTaskDetails}><div className="notification-title"><h2 id="task-editor-title">Edit task</h2><button type="button" className="quiet-button" aria-label="Close task editor" onClick={()=>setEditingTask(null)}><X size={15}/></button></div><label>Task title<input required maxLength={500} value={editingTask.title} onChange={e=>setEditingTask({...editingTask,title:e.target.value})}/></label><label>Work date<input type="date" value={editingTask.scheduledDate||''} onChange={e=>setEditingTask({...editingTask,scheduledDate:e.target.value})}/></label><label>Deadline<input type="date" value={editingTask.dueDate||''} onChange={e=>setEditingTask({...editingTask,dueDate:e.target.value})}/></label><label>Reminder date and time<input type="datetime-local" value={editingTask.reminderLocal||''} onChange={e=>setEditingTask({...editingTask,reminderLocal:e.target.value})}/></label><p>Work date, deadline and reminder are saved independently. Closed-app reminders are not reliable.</p><div className="task-editor-actions"><button type="button" className="quiet-button" onClick={()=>setEditingTask(null)}>Cancel</button><button className="primary-button">Save changes</button></div></form></div>}
  </div>;
}
