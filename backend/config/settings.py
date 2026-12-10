"""Django settings for the routing API."""

import os
import secrets
from pathlib import Path

# Build paths inside the project like this: BASE_DIR / 'subdir'.
BASE_DIR = Path(__file__).resolve().parent.parent


# Security settings come from the environment. Production (see
# render.yaml) sets DJANGO_DEBUG=false, a generated DJANGO_SECRET_KEY,
# a restricted ALLOWED_HOSTS and CORS_ALLOWED_ORIGINS. The defaults
# below keep a plain local run working without shipping any real
# secret or production behaviour in the repo.
DEBUG = os.environ.get("DJANGO_DEBUG", "false").strip().lower() == "true"

SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY")
if not SECRET_KEY:
    # Ephemeral per-process key for local runs. Sessions are not used
    # by the API, so a changing key costs nothing locally; production
    # must set DJANGO_SECRET_KEY so restarts do not invalidate the
    # admin login session.
    SECRET_KEY = "local-ephemeral-" + secrets.token_urlsafe(50)

ALLOWED_HOSTS = os.environ.get("ALLOWED_HOSTS", "*").split(",")

if os.environ.get("DJANGO_SECURE_TRANSPORT", "false").strip().lower() == "true":
    # Transport security for the hosted deployment, which sits behind
    # the platform HTTPS proxy. Off by default so a plain local HTTP
    # run is not redirected to an HTTPS address that does not exist.
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SECURE_SSL_REDIRECT = True
    SECURE_HSTS_SECONDS = 31536000
    SECURE_HSTS_INCLUDE_SUBDOMAINS = True
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True


# Application definition

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'corsheaders',
    'rest_framework',
    'routing',
]

MIDDLEWARE = [
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

ROOT_URLCONF = 'config.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'config.wsgi.application'


# Database
# https://docs.djangoproject.com/en/5.2/ref/settings/#databases

DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.sqlite3',
        'NAME': BASE_DIR / 'db.sqlite3',
    }
}


# Password validation
# https://docs.djangoproject.com/en/5.2/ref/settings/#auth-password-validators

AUTH_PASSWORD_VALIDATORS = [
    {
        'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator',
    },
]


# Internationalization
# https://docs.djangoproject.com/en/5.2/topics/i18n/

LANGUAGE_CODE = 'en-us'

TIME_ZONE = 'UTC'

USE_I18N = True

USE_TZ = True


# Static files (CSS, JavaScript, Images)
# https://docs.djangoproject.com/en/5.2/howto/static-files/

STATIC_URL = 'static/'

# Default primary key field type
# https://docs.djangoproject.com/en/5.2/ref/settings/#default-auto-field

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# The frontend runs on a different origin in dev and in production.
# Locally any origin is allowed so the Vite dev server just works.
# In production CORS_ALLOWED_ORIGINS names the deployed frontend
# origin (comma separated) and the wildcard switches off.
_cors_origins = os.environ.get("CORS_ALLOWED_ORIGINS", "").strip()
if _cors_origins:
    CORS_ALLOWED_ORIGINS = [o.strip() for o in _cors_origins.split(",")
                            if o.strip()]
    CORS_ALLOW_ALL_ORIGINS = False
else:
    CORS_ALLOW_ALL_ORIGINS = True

# The routes endpoint is public and each call fans out to the
# geocoding, routing and weather services, so anonymous calls are
# throttled per client address. NUM_PROXIES is set in production,
# where the platform proxy appends X-Forwarded-For; locally it stays
# 0 and the direct peer address is used.
REST_FRAMEWORK = {
    "DEFAULT_THROTTLE_CLASSES": [
        "rest_framework.throttling.AnonRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        "anon": "30/min",
    },
    "NUM_PROXIES": int(os.environ.get("NUM_PROXIES", "0")),
}

STATIC_ROOT = BASE_DIR / 'staticfiles'
