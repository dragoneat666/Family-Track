import { useEffect, useState } from 'react';
import { api, canUseCamera } from '../api.js';
import { preloadTracker } from '../brush/tracker.js';
import UpdateBanner from '../UpdateBanner.jsx';
import { MyDayCard } from '../kids/MyDay.jsx';
import { money } from '../chores/money.js';
import { streakLine, creditWord } from '../brush/credits.js';
import ThemePicker from '../scenes/ThemePicker.jsx';
import { usePlayer } from '../sleep/SleepScreen.jsx';
import { useStory } from '../sleep/StoriesScreen.jsx';
import { usePictureCount } from '../kids/PicturesScreen.jsx';
import { NewMark, useNews } from '../news.jsx';

export default function KidHome({ profile, onBrush, onCharacters, onExercises, onChores, onCredits, onAvatar, onWeek, onSleep, onStories, onPictures, onContacts, onSettings }) {
  const sleep = usePlayer();
  const story = useStory();
  const pictureCount = usePictureCount(profile.id);
  const news = useNews(profile);
  const [state, setState] = useState(null);
  const [themes, setThemes] = useState(false); // the theme picker is open
  const [error, setError] = useState('');
  const [chores, setChores] = useState(null);
  useEffect(() => {
    if (onChores) api.get('/api/chores').then(setChores).catch(() => { /* the button still works */ });
  }, [profile.id]);
  const myMoney = chores?.kids.find((k) => k.id === profile.id)?.balance;

  useEffect(() => {
    if (canUseCamera) preloadTracker();
    api.get(`/api/kids/${profile.id}/state`).then(setState).catch((e) => setError(e.message));
  }, [profile.id]);

  const credits = state?.credits ?? 0;
  const price = state?.piecePrice ?? 200;
  const canBuy = credits >= price;
  const streakText = streakLine(state?.streak);
  const list = state?.todayList;
  // A grown-up turned the 3D characters off: only backgrounds (picture
  // puzzles) show.
  const puzzlesOnly = state?.buildCharacters === false;

  return (
    <div className="kid-home" style={{ '--c': profile.color }}>
      <UpdateBanner />
      <header className="kid-header">
        <span className="avatar">{profile.emoji}</span>
        <h1>Hi {profile.name}!</h1>
        {onContacts && <button className="btn kid-contacts" onClick={onContacts} title="Contacts">📇</button>}
        <button className="btn gear" onClick={onSettings} title="Settings">⚙️</button>
      </header>

      <div className="kid-main">
      {onWeek && <MyDayCard profile={profile} onWeek={onWeek} />}
      {error && <p className="error">{error}</p>}
      {!state && !error && <div className="spinner" />}

      {state && (
        <div className="kid-actions">
          <button className="big-action brush" onClick={onBrush}>
            {news.tile('brush') && <NewMark corner />}
            <span className="big-emoji">🪥</span>
            <span className="big-label">Brush my teeth</span>
            {state.brushedToday && <span className="badge done">Done today ✓</span>}
            {streakText && <span className="streak-chip">{streakText}</span>}
          </button>

          {/* The theme picks the songs they brush to: any group with songs.
              Pieces are bought and put together on the Backgrounds screen. */}
          <button className="big-action build" onClick={() => setThemes(true)}>
            {news.tile('songs') && <NewMark corner />}
            <span className="big-emoji">🎵</span>
            <span className="big-label">{state.theme ? `Songs: ${state.theme.name}` : 'Pick your songs'}</span>
            <span className="small">{state.theme ? 'Tap to change your brushing songs' : 'The songs you brush to'}</span>
          </button>

          {onCredits && (
            <button className="big-action credits" onClick={onCredits}>
              {news.tile('credits') && <NewMark corner />}
              <span className="big-emoji">🪙</span>
              <span className="big-label">Credits</span>
              <span className="small">{creditWord(credits)}</span>
              {list?.total > 0 && (
                <span className={`badge${list.done >= list.total ? ' done' : ''}`}>
                  {list.done >= list.total ? 'All done today ✓' : `${list.done} of ${list.total} done today`}
                </span>
              )}
            </button>
          )}

          {onAvatar && state.hasAvatar && (
            <button className="big-action my-avatar" onClick={onAvatar}>
              {news.tile('avatar') && <NewMark corner />}
              <span className="big-emoji">🧍</span>
              <span className="big-label">My avatar</span>
            </button>
          )}

          {onSleep && (
            <button className="big-action sleep" onClick={onSleep}>
              {news.tile('sleep') && <NewMark corner />}
              <span className="big-emoji">🌙</span>
              <span className="big-label">Sleep sounds</span>
              {sleep.playing && <span className="streak-chip">🔊 Playing</span>}
            </button>
          )}

          {onStories && (
            <button className="big-action stories" onClick={onStories}>
              {news.tile('stories') && <NewMark corner />}
              <span className="big-emoji">📖</span>
              <span className="big-label">Bedtime stories</span>
              {story.playing && <span className="streak-chip">🔊 Playing</span>}
            </button>
          )}

          {/* Shown once a grown-up has sent some (Kids Setup -> Pictures). */}
          {onPictures && pictureCount?.total > 0 && (
            <button className="big-action pictures" onClick={onPictures}>
              <span className="big-emoji">📸</span>
              <span className="big-label">Pictures</span>
              {pictureCount.fresh > 0 && <span className="badge new">{pictureCount.fresh} new</span>}
            </button>
          )}

          {onCharacters && (
            <button className="big-action characters" onClick={onCharacters}>
              {news.tile('characters') && <NewMark corner />}
              <span className="big-emoji">{puzzlesOnly ? '🖼️' : '⭐'}</span>
              <span className="big-label">{puzzlesOnly ? 'Backgrounds' : 'Characters'}</span>
              {canBuy && <span className="streak-chip">🪙 {creditWord(credits)} to spend</span>}
            </button>
          )}

          {onExercises && (
            <button className="big-action exercise" onClick={onExercises}>
              {news.tile('exercises') && <NewMark corner />}
              <span className="big-emoji">🏃</span>
              <span className="big-label">Exercises</span>
            </button>
          )}

          {onChores && (
            <button className="big-action chores" onClick={onChores}>
              {news.tile('chores') && <NewMark corner />}
              <span className="big-emoji">🧹</span>
              <span className="big-label">Chores</span>
              {myMoney != null && <span className="small">My money: {money(myMoney)}</span>}
            </button>
          )}
        </div>
      )}
      </div>
      {themes && (
        <ThemePicker profile={profile} current={state?.theme} news={news} onClose={() => { setThemes(false); news.reload(); }}
          onPicked={(theme) => { setState((s) => ({ ...s, theme })); setThemes(false); news.reload(); }} />
      )}
    </div>
  );
}
