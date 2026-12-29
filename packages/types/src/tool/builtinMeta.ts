export interface Meta {
  /**
   * avatar
   * @desc Avatar of the plugin
   * @nameEN Avatar
   * @descEN Plugin avatar
   */
  avatar?: string;
  /**
   * description
   * @desc Description of the plugin
   * @nameEN Description
   * @descEN Plugin description
   */
  description?: string;
  /**
   * readme
   * @desc Long-form readme content for the plugin
   */
  readme?: string;
  /**
   * tags
   * @desc Tags of the plugin
   * @nameEN Tags
   * @descEN Plugin tags
   */
  tags?: string[];
  title: string;
}
