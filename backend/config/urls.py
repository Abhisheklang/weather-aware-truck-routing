"""Root URLs: the admin site, and the routing API under /api/."""
from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/', include('routing.urls')),
]
