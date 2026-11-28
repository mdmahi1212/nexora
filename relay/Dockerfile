FROM python:3.12-slim
WORKDIR /relay
COPY config.py server.py ./
RUN useradd -r relay
USER relay
EXPOSE 8790
CMD ["python", "-u", "server.py"]
