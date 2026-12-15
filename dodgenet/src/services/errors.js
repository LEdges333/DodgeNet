import i18n from '../i18n';

// The backend answers errors as {"code": "user_not_found", "message": "<English text>"}
// (see api_error() in backend/app.py). The code is mapped to the translation key
// `serverErrors.<code>` in src/locales/*.json.
//
// Fallback: an unknown code (no translation yet) or no response at all (network down) -> the translated
// `fallbackKey`. The person never gets the raw English text of the server or of the network library
// ("Network Error", "Request failed with status code 500"): it says nothing to them. It goes to the console.
export function errorMessage(error, fallbackKey) {
  const data = error.response?.data;

  if (data?.code && i18n.exists(`serverErrors.${data.code}`)) {
    return i18n.t(`serverErrors.${data.code}`);
  }
  console.warn('[errors] no translated message for:', data?.code ?? error.message);
  return i18n.t(fallbackKey);
}
