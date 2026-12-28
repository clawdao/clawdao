# Makefile — minimal wrappers around docker compose. Everything else
# happens by hand inside the container (`make shell`).

COMPOSE := docker compose

.PHONY: up shell release down reset help

help:
	@echo "clawdao-builder targets:"
	@echo "  up         build image + start container (background)"
	@echo "  shell      enter container bash — do everything else by hand"
	@echo "  release    run yarn release inside the container (Linux AppImage + repack)"
	@echo "  down       stop + remove container (volume + image kept)"
	@echo "  reset      down -v (wipes home volume; rebuild needed)"

up:
	$(COMPOSE) up -d --build

shell:
	$(COMPOSE) exec clawdao bash

release:
	$(COMPOSE) exec clawdao bash -lc 'cd /workspace && yarn release'

down:
	$(COMPOSE) down

reset:
	$(COMPOSE) down -v