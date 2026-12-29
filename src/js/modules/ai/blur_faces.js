import app from './../../app.js';
import config from './../../config.js';
import Dialog_class from './../../libs/popup.js';
import Base_layers_class from './../../core/base-layers.js';
import AI_runtime_class from './../../libs/ai-runtime.js';
import {findFaces, blurFaces} from './../../libs/face-finder.js';
import alertify from './../../../../node_modules/alertifyjs/build/alertify.min.js';

var instance = null;

/**
 * AI > Blur Faces. Finds faces in the browser and makes them unrecognizable.
 */
class AI_blur_faces_class {

	constructor() {
		//singleton
		if (instance) {
			return instance;
		}
		instance = this;

		this.POP = new Dialog_class();
		this.Base_layers = new Base_layers_class();
		this.AI = new AI_runtime_class();
	}

	blur_faces() {
		var _this = this;

		if (config.layer.type != 'image') {
			alertify.error('This layer must contain an image. Please convert it to raster to apply this tool.');
			return;
		}

		var source = this.Base_layers.convert_layer_to_canvas(null, true);
		var layer_id = config.layer.id;
		var faces = [];

		var detecting = this.AI.run('Finding faces', async () => {
			var run = await this.AI.load_face_model();
			this.AI.show_progress('Finding faces');
			await this.AI.next_frame();
			faces = await findFaces(source, run);
			if (faces.length == 0) {
				alertify.error('No faces found. Nothing is blurred.');
				return;
			}
			alertify.success('Faces found: ' + faces.length + '. Check the image, a face can be missed.');
			if (this.POP.active) {
				this.POP.preview_handler();
			}
		});

		var settings = {
			title: 'Blur Faces',
			preview: true,
			params: [
				{name: "strength", title: "Strength:", value: 40, range: [0, 100]},
			],
			on_change: function (params, canvas_preview, w, h) {
				canvas_preview.clearRect(0, 0, w, h);
				canvas_preview.drawImage(blurFaces(source, faces, w, h, params.strength), 0, 0);
			},
			on_finish: async function (params) {
				//OK can be pressed while faces are still being searched
				await detecting;
				if (faces.length == 0) {
					return;
				}
				var result = blurFaces(source, faces, source.width, source.height, params.strength);
				return app.State.do_action(
					new app.Actions.Bundle_action('blur_faces', 'Blur Faces', [
						new app.Actions.Update_layer_image_action(result, layer_id),
					])
				);
			},
		};
		this.POP.show(settings);
	}

}

export default AI_blur_faces_class;
