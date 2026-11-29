{
  description = "Smooth, customizable screen rotation animations for GNOME Shell";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
      metadata = builtins.fromJSON (builtins.readFile ./metadata.json);
      extensionUuid = metadata.uuid;

      mkExtension =
        pkgs:
        pkgs.stdenvNoCC.mkDerivation {
          pname = "gnome-shell-extension-spin-my-screen";
          version = toString metadata.version;
          src = self;

          nativeBuildInputs = [ pkgs.glib ];

          dontConfigure = true;
          dontBuild = true;

          installPhase = ''
            runHook preInstall

            dir="$out/share/gnome-shell/extensions/${extensionUuid}"
            mkdir -p "$dir/schemas"

            install -Dm644 metadata.json "$dir/metadata.json"
            cp -r src/. "$dir/"
            install -Dm644 schemas/*.gschema.xml "$dir/schemas/"
            glib-compile-schemas --strict "$dir/schemas"

            runHook postInstall
          '';

          passthru = {
            inherit extensionUuid;
            extensionPortalSlug = "spin-my-screen";
          };

          meta = {
            description = metadata.description;
            homepage = metadata.url;
            license = pkgs.lib.licenses.gpl3Plus;
            platforms = pkgs.lib.platforms.linux;
          };
        };
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          ext = mkExtension pkgs;
        in
        {
          default = ext;
          spin-my-screen = ext;
        }
      );

      overlays.default = _final: prev: {
        gnomeExtensions = (prev.gnomeExtensions or { }) // {
          spin-my-screen = mkExtension prev;
        };
      };

      checks = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          unit-tests =
            pkgs.runCommand "spin-my-screen-tests"
              {
                nativeBuildInputs = [
                  pkgs.gjs
                  pkgs.glib
                ];
              }
              ''
                cp -r ${self} src
                chmod -R u+w src
                cd src
                glib-compile-schemas --strict --dry-run schemas
                gjs -m tests/run.js
                touch "$out"
              '';
        }
      );

      devShells = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.gjs
              pkgs.glib
              pkgs.gnumake
              pkgs.python3
              pkgs.zip
            ];
          };
        }
      );
    };
}
