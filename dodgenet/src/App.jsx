import React from 'react'; 
import './App.css';
import { Routes, Route, Link, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';


import Profile from './pages/profile';
import Settings from './pages/settings';
import ChangePassword from './pages/changepassword';
import Chat from './pages/chat';
import GroupChat from './pages/groupchat';
import ChatList from './pages/chatlist';
import Registration from './pages/registration';
import ConnectionStatus from './components/ConnectionStatus';
import Login from './pages/login';
import RealtimeBridge from './components/RealtimeBridge';
import Notifier from './components/Notifier';
import CallOverlay from './components/CallOverlay';

function App() {
  const { t } = useTranslation();

  const isLoggedIn = Boolean(localStorage.getItem('token'));

  if (!isLoggedIn) {
    return (
      <div className="app-container">
        <div className="side-bar">
          <div className="side-bar-brand">
            <h2>DodgeNet</h2>
            <span>{t('app.tagline')}</span>
          </div>

          <ConnectionStatus />
        </div>

        <div className="main-content"> 
          <Routes>
            <Route path="/registration" element={<Registration />} /> 
            <Route path="/login" element={<Login />} />    
            <Route path="*" element={<Navigate to="/login" replace />}/>
          </Routes>
        </div>
      </div>
    );
  }
       
    
  return (
    <div className="app-container">
      <RealtimeBridge />
      <Notifier />
      <CallOverlay />
      {/* sidebar for navigation */}
      <div className="side-bar">
        <div className="side-bar-brand">
          <h2>DodgeNet</h2>
          <span>{t('app.tagline')}</span>
        </div>

        {/* Links Menu */}
        <nav className="nav-bar">
          <Link className="Link" to="/">{t('nav.chat')}</Link>
          <Link className="Link" to="/profile">{t('nav.profile')}</Link>
          <Link className="Link" to="/settings">{t('nav.settings')}</Link>
        </nav>

        {/* secure */}
        <ConnectionStatus />
      </div>

      {/* Main content area */}
      <div className="main-content">
        <Routes>
          {/* Contact page (chat list) */}
          <Route path="/" element={<ChatList />} />
          <Route path="/chatlist" element={<ChatList />} />
          {/* Chat page with a specific user */}
          <Route path="/chat/:userId" element={<Chat />} />
          {/* Group chat */}
          <Route path="/group/:groupId" element={<GroupChat />} />
          <Route path="/profile" element={<Profile />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/change-password" element={<ChangePassword />} />
          <Route path="/registration" element={<Registration />} /> 
          <Route path="/login" element={<Login />} />        
        </Routes>
      </div>
    </div>
  );
}

export default App;
