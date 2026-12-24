location ^~ /internal/techinhot/knowledge/ {
    limit_except POST { deny all; }
    client_max_body_size 4m;
    proxy_pass http://127.0.0.1:18881;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_read_timeout 30s;
    proxy_buffering off;
    proxy_request_buffering off;
    access_log off;
}
