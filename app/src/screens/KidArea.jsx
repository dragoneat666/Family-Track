import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { notify } from '../notify.js';
import KidHome from './KidHome.jsx';
import Brush from './Brush.jsx';
import BrushStart from './BrushStart.jsx';
import Build from './Build.jsx';
import { Characters, CharacterDetail } from './Characters.jsx';
import Exercises from '../exercises/Exercises.jsx';
import { MyWeek } from '../kids/MyDay.jsx';
import ContactsScreen from '../contacts/ContactsScreen.jsx';
import KidChores from '../chores/KidChores.jsx';
import KidCredits from '../credits/KidCredits.jsx';
import KidAvatar from '../avatar/KidAvatar.jsx';
import SleepScreen from '../sleep/SleepScreen.jsx';
import StoriesScreen from '../sleep/StoriesScreen.jsx';
import PicturesScreen from '../kids/PicturesScreen.jsx';

// A kid's screens: home (with My Day), brushing, building, exercises, the
// Characters screen, My Week, sleep sounds and Contacts (to look numbers up). Used for real kids and for the test kid in the parent area (top =
// anything to show above the home screen).
export default function KidArea({ profile, onSettings, top }) {
  const [screen, setScreen] = useState({ name: 'home' });
  const go = (name, extra = {}) => setScreen({ name, ...extra });
  const home = () => go('home');
  const { characterId } = screen;

  // A grown-up made reminders for this kid: this tablet needs to be allowed
  // to show notifications (Android asks once).
  useEffect(() => {
    if (!notify.available || profile.isTest) return;
    api.get('/api/reminders/today')
      .then((r) => r.reminders.length && notify.allow())
      .catch(() => { /* no server right now: next time */ });
  }, [profile.id]);

  switch (screen.name) {
    case 'brush':
      return <BrushStart profile={profile} onExit={home} onStart={(song) => go('brushing', { song })} />;
    case 'brushing':
      // onExit('characters'): the Backgrounds (or Characters) screen, to spend credits.
      return <Brush profile={profile} song={screen.song} onExit={(to) => (to === 'characters' ? go('characters') : home())} />;
    case 'build':
      return (
        <Build
          profile={profile}
          characterId={characterId}
          onExit={() => (screen.from === 'character' ? go('character', { characterId }) : home())}
        />
      );
    case 'exercises':
      return <Exercises profile={profile} onExit={home} />;
    case 'week':
      return <MyWeek profile={profile} onExit={home} />;
    case 'chores':
      return <KidChores profile={profile} onExit={home} />;
    case 'credits':
      return <KidCredits profile={profile} onExit={home} onBrush={() => go('brush')} />;
    case 'avatar':
      return <KidAvatar profile={profile} onExit={home} />;
    case 'sleep':
      return <SleepScreen profile={profile} onExit={home} />;
    case 'stories':
      return <StoriesScreen profile={profile} onExit={home} />;
    case 'pictures':
      return <PicturesScreen profile={profile} onExit={home} />;
    case 'contacts':
      return (
        <div className="kid-page" style={{ '--c': profile.color }}>
          <header className="kid-page-header">
            <button data-back className="btn" onClick={home}>← Back</button>
            <h1>📇 Contacts</h1>
          </header>
          <ContactsScreen canEdit={false} />
        </div>
      );
    case 'characters':
      return <Characters profile={profile} onExit={home} onOpen={(id) => go('character', { characterId: id })} />;
    case 'character':
      return (
        <CharacterDetail
          profile={profile}
          characterId={characterId}
          onExit={() => go('characters')}
          onBuild={() => go('build', { characterId, from: 'character' })}
        />
      );
    default:
      return (
        <>
          {top}
          <KidHome
            profile={profile}
            onBrush={() => go('brush')}
            onCharacters={() => go('characters')}
            onExercises={() => go('exercises')}
            onChores={() => go('chores')}
            onCredits={() => go('credits')}
            onAvatar={() => go('avatar')}
            onWeek={() => go('week')}
            onSleep={() => go('sleep')}
            onStories={() => go('stories')}
            onPictures={() => go('pictures')}
            onContacts={() => go('contacts')}
            onSettings={onSettings}
          />
        </>
      );
  }
}
