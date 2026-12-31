location = /internal/techinhot/origin {
    proxy_pass http://127.0.0.1:13102;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 210s;
    proxy_buffering off;
    access_log off;
}
location = /internal/techinhot/collect {
    limit_except POST { deny all; }
    client_max_body_size 48k;
    proxy_pass http://127.0.0.1:13103;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_read_timeout 100s;
    access_log off;
}
