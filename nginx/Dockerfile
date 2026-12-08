# Image load balancer berbasis Nginx
FROM nginx:1.27-alpine

# Ganti konfigurasi default dengan konfigurasi load balancer
RUN rm /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/conf.d/catatanku.conf

EXPOSE 80
