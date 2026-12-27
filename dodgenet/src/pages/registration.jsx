import React from 'react';
import {useState} from 'react';
import {Link} from 'react-router-dom';
import {useNavigate} from 'react-router-dom';
import {registerUser, loginUser} from '../services/api';
import {toast} from '../services/toast';
import {useTranslation} from 'react-i18next';
import {handleFormArrowNav} from '../utils/formNavigation';
import '../App.css';


function Registration() {
  const { t } = useTranslation();

  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Hook for redirection after successful registration
  const navigate = useNavigate();

  // The registration function (moved here)
  const handleRegister = async (e) => {
    e.preventDefault();

    // The browser's own bubbles are off (noValidate): they speak the language of the browser, not of the app.
    // The format of the e-mail is checked by the server, it answers with a translated message.
    if (!username.trim() || !email.trim() || !password) {
      toast.error(t('serverErrors.registration_fields_required'));
      return;
    }

    try {
      await registerUser(username, email, password);
    } catch (error) {
      toast.error(error.message);
      console.error('Error Details:', error);   // the details are for the developer's console, not for the person
      return;
    }

    // The account exists now: sign in right away instead of sending the user to the login page.
    try {
      const data = await loginUser(username, password);
      toast.success(t('login.welcome', { name: data.username }));
      navigate('/');
    } catch (error) {
      console.error('Auto-login failed:', error);
      toast.info(t('registration.created'));
      navigate('/login');
    }
  };

  return (
    <div className="register-main">
      <h1>{t('registration.title')}</h1>
      {/* We bind the function to the form submission event */}
      <form className="register-form" onSubmit={handleRegister} onKeyDown={handleFormArrowNav} noValidate>
        <input 
          type="text" 
          placeholder={t('registration.usernamePlaceholder')} 
          value={username}
          onChange={(e) => setUsername(e.target.value)} // Updating the status
          autoComplete="username"
          required
        />
        <p className="form-hint">{t('registration.usernameHint')}</p>
        <input 
          type="email" 
          placeholder={t('registration.emailPlaceholder')} 
          value={email}
          onChange={(e) => setEmail(e.target.value)} // Updating the status
          required
        />
        <input 
          type="password" 
          placeholder={t('registration.passwordPlaceholder')} 
          value={password}
          onChange={(e) => setPassword(e.target.value)} // Updating the status
          autoComplete="new-password"
          required
        />
        <p className="form-hint">{t('registration.passwordHint')}</p>
        <button type="submit">{t('registration.submit')}</button>
      </form>
      <p>
        {t('registration.hasAccount')}{' '}
        <Link to="/login">{t('registration.signIn')}</Link>
      </p>
    </div>
  );
}

export default Registration;

