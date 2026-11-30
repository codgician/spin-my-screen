UUID := spin-my-screen@codgician.me
BUILD_DIR := build/$(UUID)
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
PREVIEW_PORT ?= 4173

.PHONY: build pack install uninstall test preview nested rotate-cw rotate-ccw rotate-180 lock unlock smoke clean

build: clean
	mkdir -p $(BUILD_DIR)/schemas
	cp metadata.json $(BUILD_DIR)/
	cp -r src/. $(BUILD_DIR)/
	cp schemas/*.gschema.xml $(BUILD_DIR)/schemas/
	glib-compile-schemas --strict $(BUILD_DIR)/schemas

pack: build
	cd $(BUILD_DIR) && zip -qr ../$(UUID).shell-extension.zip .
	@echo "Built build/$(UUID).shell-extension.zip"

install: build
	rm -rf "$(INSTALL_DIR)"
	mkdir -p "$(dir $(INSTALL_DIR))"
	cp -r $(BUILD_DIR) "$(INSTALL_DIR)"
	@echo "Installed to $(INSTALL_DIR)"

uninstall:
	rm -rf "$(INSTALL_DIR)"

test:
	@if command -v gjs >/dev/null 2>&1; then \
		gjs -m tests/run.js; \
	elif command -v node >/dev/null 2>&1; then \
		node tests/run.js; \
	else \
		echo "Install gjs or node to run unit tests" >&2; exit 1; \
	fi

preview:
	@echo "Open http://localhost:$(PREVIEW_PORT)/preview/ (Ctrl+C to stop)"
	python3 -m http.server $(PREVIEW_PORT)

nested:
	./scripts/nested-session.sh devkit

rotate-cw:
	./scripts/nested-session.sh rotate cw

rotate-ccw:
	./scripts/nested-session.sh rotate ccw

rotate-180:
	./scripts/nested-session.sh rotate 180

lock:
	./scripts/nested-session.sh lock

unlock:
	./scripts/nested-session.sh unlock

smoke:
	./scripts/nested-session.sh smoke

clean:
	rm -rf build
